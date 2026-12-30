// 📄 ui/onlineGame.js
// منطق الأونلاين — إنشاء غرفة، انضمام، حركات
import { audioManager } from "../audio/audioManager.js?v=1798586826";
import { setMyPresence, presenceNote, presenceCode } from "../presence.js?v=1798586826";
import { updateScoreboard } from "./scoreboard.js?v=1798586826";
import { config } from "../config/config.js?v=1798586826";
import { onlineManager, matchHint, listLiveMatches, getLiveEntry, liveMatchState, readMyFriends, readPresenceOnce, LIVE_LIMIT } from "../firebase.js?v=1798586826";
import { applyOnlineMove, undoLine, skipInactiveTurn, waitForRender, boardReady, replayPower } from "./boardRenderer.js?v=1798586826";
import { applyClockState, stopTurnTimer, wasIdle } from "./turnTimer.js?v=1798586826";
import { state } from "../core/state.js?v=1798586826";
import { getCurrentUser } from "../auth.js?v=1798586826";
import { normalizeRoomCode, isJoinableRoomCode, formatRoomCode } from "../core/roomCode.js?v=1798586826";
import { endGame, recordForfeit, recordElimination, playedNow } from "./gameEnd.js?v=1798586826";
import { renderTurnText } from "./turnManager.js?v=1798586826";
import { esc } from "./safeText.js?v=1798586826";
import { refreshInventory } from "./powersUI.js?v=1798586826";
import { createJudge, isInnocent } from "../core/replay.js?v=1798586826";
import { getElementMap } from "../core/specialSquares.js?v=1798586826";

export function initOnlineGame({ onGameStart, gameSetupApi, onDormant = null,
                                 // 2ب: "بدأت — تشاهدها؟" (المحاكي يمرّر جوابه)
                                 confirmWatch = (msg) => (typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(msg) : false) }) {
  onlineManager.outCheck = isOutOfMatch;   // v41.1: اللوحة تسأل "هل خرجتُ؟" (التوهّج تحت المؤشر لمن يلعب فقط)
  const stepName        = document.getElementById("online-step-name");
  const stepLobby       = document.getElementById("online-step-lobby");
  const stepPlaying     = document.getElementById("online-step-playing");
  const playerNameInput = document.getElementById("player-name-input");
  const roomCodeInput   = document.getElementById("room-code-input");
  const createRoomBtn   = document.getElementById("create-room-btn");
  const joinRoomBtn     = document.getElementById("join-room-btn");
  const randomMatchBtn  = document.getElementById("random-match-btn");
  const cancelSearchBtn = document.getElementById("cancel-search-btn");
  const stepSearching   = document.getElementById("online-step-searching");
  const searchingText   = document.getElementById("searching-text");
  const cancelRoomBtn   = document.getElementById("cancel-room-btn");
  const onlineBackBtn   = document.getElementById("online-back-btn");
  const copyCodeBtn     = document.getElementById("copy-code-btn");
  const roomCodeDisplay = document.getElementById("room-code-display");
  const lobbyStatusText = document.getElementById("lobby-status-text");
  const onlineError     = document.getElementById("online-error");
  const onlineMyName    = document.getElementById("online-my-name");
  const onlineOppName   = document.getElementById("online-opp-name");
  const onlineTurnInd   = document.getElementById("online-turn-indicator");
  const onlineScreen    = document.getElementById("online-screen");
  const setupScreen     = document.getElementById("setup-screen");

  const stepMultiCount  = document.getElementById("online-step-multi-count");
  const stepMultiLobby  = document.getElementById("online-step-multi-lobby");
  const stepRandCount   = document.getElementById("online-step-random-count");
  // عناصر عدّاد البحث ونافذة الموافقة والعدّ التنازلي
  const searchCountdownEl = document.getElementById("search-countdown");
  const approvalModal     = document.getElementById("approval-modal");
  const approvalTitle     = document.getElementById("approval-title");
  const approvalPlayers   = document.getElementById("approval-players");
  const approvalTimer     = document.getElementById("approval-timer");
  const approvalAccept    = document.getElementById("approval-accept");
  const approvalReject    = document.getElementById("approval-reject");
  const approvalNote      = document.getElementById("approval-note");
  const startCountdownEl  = document.getElementById("start-countdown");
  const startCountdownNum = document.getElementById("start-countdown-num");
  // اقتراح اللعب ضد الكمبيوتر عند الانتظار وحيداً طويلاً
  const aiSuggestBox      = document.getElementById("ai-suggest-box");
  const aiSuggestDismiss  = document.getElementById("ai-suggest-dismiss");
  const LONE_WAIT_SEC     = 20;   // موحّدة مع مهلة البحث الجماعي (قابلة للضبط)
  let _loneTimerId = null, _aiSuggestDismissed = false;

  // الانتظار وحيداً: **بلا عدّاد** (قرار المستخدم v35.1) — لا شيء يحدث عند "الصفر"،
  // البحث مستمر. المؤقّت هنا فقط ليُظهر بديل الكمبيوتر بعد 20 ثانية وحيداً.
  // (العدّاد الوحيد في البحث هو عدّاد **المجموعة**: يبدأ لحظة تكوّنها بلاعبَين)
  function startLoneWaitTimer() {
    if (_loneTimerId || _aiSuggestDismissed) return;
    _loneTimerId = setTimeout(() => {
      _loneTimerId = null;
      // نعرضه فقط لو ما زلنا نبحث ووحدنا
      if ((_lastLobbyCount <= 1) && !_aiSuggestDismissed) {
        aiSuggestBox?.classList.remove("hidden");
      }
    }, LONE_WAIT_SEC * 1000);
  }
  function stopLoneWaitTimer() {
    if (_loneTimerId) { clearTimeout(_loneTimerId); _loneTimerId = null; }
    aiSuggestBox?.classList.add("hidden");
  }

  // إظهار بديل الكمبيوتر فوراً (عند بقاء اللاعب وحيداً بعد مغادرة الآخرين)
  function showAISuggestNow(msg) {
    if (_aiSuggestDismissed) return;
    stopLoneWaitTimer();
    searchCountdownEl?.classList.add("hidden");
    if (msg && searchingText) searchingText.innerHTML = msg;
    aiSuggestBox?.classList.remove("hidden");
  }

  // بدء لعبة ضد الكمبيوتر بصعوبة مختارة (من صندوق الانتظار أو نافذة الموافقة)
  async function goPlayAI(difficulty) {
    stopLoneWaitTimer(); stopSearchCountdown();
    // إن كنا داخل جولة موافقة: نُعلم الباقين برفضنا (نحن نغادر فعلاً)
    if (_approvalOpen) { try { await onlineManager.setApprovalDecision("rejected"); } catch {} }
    closeApproval();
    _isMultiSearch = false;
    try { await onlineManager.leaveRoom(); } catch {}
    try { await onlineManager.cancelRandomMatch(); } catch {}
    onlineScreen.classList.add("hidden");
    const size = +document.getElementById("grid-size").value || 4;
    gameSetupApi?.startAIGame(size, difficulty);
  }

  // كل أزرار الصعوبة (في الصندوق والنافذة) — نقرة واحدة = اختيار + بدء
  document.querySelectorAll('.ai-diff-btn').forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.currentTarget.blur();
      goPlayAI(e.currentTarget.dataset.diff || 'medium');
    });
  });
  aiSuggestDismiss?.addEventListener("click", (e) => {
    e.currentTarget.blur();
    _aiSuggestDismissed = true;
    aiSuggestBox?.classList.add("hidden");
  });
  let _lastLobbyCount = 0, _lobbyNames = {}, _waitStartedAt = null;
  let _lobbyPlayers = {};     // قائمة اللاعبين الحاضرين فعلياً (لحساب المسؤول عن الجولة)
  let _waitFixTimer = null;   // شبكة أمان لضبط ختم الانتظار
  let _waitGuardRound = null; // جولة نحرس انتظارنا فيها (منع البقاء منتظراً للأبد)
  let _searchStartedAt = null; // ختم بدء البحث الحالي (لتجاهل جولات موافقة أقدم)

  // طلب إنشاء أو انضمام جارٍ (لم تظهر شاشته بعد): لا تُقبل دعوة صديق في منتصفه (v35.9 — مراجعة ثانية)
  let _opBusy = 0;
  // 2أ: تحميل مشاهدة (بعد "شاهد" وقبل اللوحة) — الحضور "يشاهد" لا "في مباراة" لحظة التحميل
  let _spectateLoading = false;
  let _presenceTimer = null;   // مزامنة الحضور مع المباراة (syncPresence أدناه) — مُعرَّف قبل showStep التي تبدؤها
  async function busyOp(fn) { _opBusy++; try { return await fn(); } finally { _opBusy--; } }

  function showStep(step) {
    stepName.classList.add("hidden");
    stepLobby.classList.add("hidden");
    stepPlaying.classList.add("hidden");
    stepSearching?.classList.add("hidden");
    stepMultiCount?.classList.add("hidden");
    stepMultiLobby?.classList.add("hidden");
    stepRandCount?.classList.add("hidden");
    stepLive?.classList.add("hidden");
    if (step !== "live") stopLiveRefresh();
    onlineError.classList.add("hidden");
    if (step === "name" || step === "lobby") {
      if (getCurrentUser()?.displayName) playerNameInput.value = getCurrentUser().displayName;
    }
    if (step === "name")        stepName.classList.remove("hidden");
    if (step === "lobby")       stepLobby.classList.remove("hidden");
    if (step === "playing")     stepPlaying.classList.remove("hidden");
    if (step === "playing") { try { stopLoneWaitTimer(); } catch {} }
    // مباراة تبدأ الآن (تحميلها يأخذ لحظات): الحضور "في مباراة" من هذه اللحظة — كالدعوات (مراجعة v35.9)
    if (step === "playing") startPresenceSync();
    if (step === "searching")   stepSearching?.classList.remove("hidden");
    if (step === "multiCount")  stepMultiCount?.classList.remove("hidden");
    if (step === "multiLobby")  stepMultiLobby?.classList.remove("hidden");
    if (step === "randomCount") stepRandCount?.classList.remove("hidden");
    if (step === "live")        stepLive?.classList.remove("hidden");
  }

  function showError(msg) { onlineError.textContent = msg; onlineError.classList.remove("hidden"); }

  // 3.3ج-6: خانة الكود من هنا أيضاً — صفحة قديمة محفوظة (index.html بخانة 6) مع هذا الكود كانت تقطع الرقم الجديد.
  // 40 خانة: الرقم يُلصق غالباً من محادثة بنص حوله (يُستخرج منه)
  if (roomCodeInput) {
    try {
      roomCodeInput.maxLength = 40;
      roomCodeInput.placeholder = "كود الغرفة (8 خانات)";
      roomCodeInput.dir = "ltr";
      roomCodeInput.spellcheck = false;
      roomCodeInput.setAttribute("autocapitalize", "characters");
      roomCodeInput.setAttribute("autocorrect", "off");
    } catch {}
  }
  const BAD_CODE = "❗ الكود 8 خانات: حروف إنجليزية وأرقام (مثل K7Q4-M3XP)";

  // 3.3ج-6 / 3.6أ: غرفتي الخاصة لم يتجدّد عمرها قرابة ساعة (الصفحة جُمّدت في الخلفية) — نلغيها ونرجع بشرح (رقمها صار يُقرأ)
  onlineManager.onHostExpired(async () => {
    try { await onlineManager.leaveRoom(); } catch {}
    showStep("name");
    showError("⏱️ انتهت مدة انتظار الغرفة (توقّفت الصفحة قرابة ساعة) — أنشئ غرفة جديدة وشارك كودها");
  });

  function getPlayerName() {
    const name = playerNameInput.value.trim();
    if (!name) { showError("❗ أدخل اسمك أولاً!"); return null; }
    return name;
  }

  // ── إنشاء غرفة ──────────────────────────────────────────────
  createRoomBtn?.addEventListener("click", async () => {
    if (_opBusy > 0) return;   // طلب آخر لم ينتهِ (نقرات سريعة على شبكة بطيئة — مراجعة v35.9 الثالثة)
    const name = getPlayerName(); if (!name) return;
    createRoomBtn.disabled = true;
    try {
      const gridSize = +document.getElementById("grid-size").value;
      config.rows = config.cols = gridSize;
      config.players = 2; config.online = true; config.onlinePlayerNum = 1;

      onlineManager.onOpponentJoined(oppName => {
        config.onlinePlayerNames = { 1: name, 2: oppName };
        onlineMyName.textContent  = name;
        onlineOppName.textContent = oppName;
        showStep("playing");
        launchOnlineGame(1, onlineTurnInd, onGameStart);
      });

      const code = await busyOp(() => onlineManager.createRoom(config, name));
      // تُركت الغرفة أثناء إنشائها (v35.9): لا شاشة انتظار فوق ما بعدها
      if (onlineManager.roomCode !== code) return;
      roomCodeDisplay.textContent = formatRoomCode(code);   // 3.3ج-6: K7Q4-M3XP
      roomCodeDisplay.classList.remove("hidden");
      copyCodeBtn.classList.remove("hidden");
      document.getElementById("lobby-share-hint").classList.remove("hidden");
      showStep("lobby");
      lobbyStatusText.textContent = "بانتظار الخصم...";
    } catch (e) { showError(e.message); }
    finally { createRoomBtn.disabled = false; }
  });

  // ── نسخ الكود ────────────────────────────────────────────────
  copyCodeBtn?.addEventListener("click", () => {
    navigator.clipboard?.writeText(roomCodeDisplay.textContent);
    copyCodeBtn.textContent = "✅ تم النسخ!";
    setTimeout(() => { copyCodeBtn.textContent = "📋 نسخ الكود"; }, 2000);
  });

  // ── الانضمام لغرفة ───────────────────────────────────────────
  // 2ب (2.5): زر "شاهد بالكود" أُزيل — المشاهدة من شاشة المباريات الجارية ومن قائمة الأصدقاء، وكود مباراة بدأت في خانة
  // الانضمام يعرض مشاهدتها ("بدأت — تشاهدها؟")
  const stepLive    = document.getElementById("online-step-live");
  const liveBtn     = document.getElementById("live-matches-btn");
  const liveList    = document.getElementById("live-list");
  const liveEmpty   = document.getElementById("live-empty");
  const liveLoading = document.getElementById("live-loading");
  const liveError   = document.getElementById("live-error");
  const liveBack    = document.getElementById("live-back-btn");
  // v39.2 (فحصك 2026-12-23): نافذة "جارٍ فتح المباراة" الصغيرة كانت تعرض بقايا مباراتي السابقة ("🟢 دورك!" وأسماءها) قبل
  // أن تُفتح المشاهدة — نص محايد وشريط الأسماء مخفي حتى تصل أسماء المباراة (launchSpectator يكتبها ويُظهره)
  function prepSpectatePanel() {
    onlineMyName.textContent = ""; onlineOppName.textContent = "";
    const bar = document.getElementById("online-game-bar"); if (bar) bar.style.visibility = "hidden";
    onlineTurnInd.textContent = "👁️ جارٍ فتح المباراة..."; onlineTurnInd.style.color = "#60a5fa";
  }
  const unprepSpectatePanel = () => { const bar = document.getElementById("online-game-bar"); if (bar) bar.style.visibility = ""; };

  // مشاهدة مباراة جارية بكودها (من الشاشة أو من "بدأت — تشاهدها؟")؛ الخطأ يعود للخطوة التي جاء منها
  async function spectateCode(code, backStep = "name") {
    if (_opBusy > 0 || _spectateLoading) return false;
    _spectateLoading = true;
    try {
      prepSpectatePanel();
      showStep("playing");   // من داخل النطاق الصحيح
      await launchSpectator(code, onlineTurnInd, onGameStart, { liveOnly: true });
      return true;
    } catch (e) {
      // 3.6أ: نعود للخطوة والرسالة فيها — كانت "lobby" (انتظار المنشئ: "🏠 غرفتك جاهزة!") فتختفي الرسالة معها
      _spectateLoading = false;
      unprepSpectatePanel();
      if (backStep === "live") { openLive(); showLiveError(e.message || "تعذّرت المشاهدة"); }
      else if (backStep === "menu") {      // رجوع بعد التحديث تعذّر: القائمة الرئيسية وإشعار
        showStep("name"); onlineScreen.classList.add("hidden"); setupScreen.classList.remove("hidden");
        showLeaveToast(/انتهت/.test(e.message || "") ? "👁️ انتهت المباراة التي كنت تشاهدها" : `👁️ تعذّر الرجوع للمشاهدة: ${e.message || "حاول مجدداً"}`);
      }
      else { showStep("name"); showError(e.message || "تعذّرت المشاهدة"); }
      syncPresence();
      return false;
    } finally { _spectateLoading = false; }
  }
  // كود مباراة بدأت في خانة الانضمام (الانضمام رُفض): نعرض مشاهدتها — إن كانت جارية وليست مباراتي
  async function offerWatchStarted(code) {
    let prob = "x";
    try { prob = await onlineManager.spectateCheck(code, { liveOnly: true }); } catch {}
    if (prob) return false;
    if (!confirmWatch("⚔️ هذه المباراة بدأت — تشاهدها؟")) { onlineError.classList.add("hidden"); return true; }   // لا خطأ: اختار ألا يشاهد
    await spectateCode(code, "name");
    return true;
  }

  // ── 2ب (2.4): شاشة المباريات الجارية ──
  let _liveTimer = null, _liveSeq = 0;
  function stopLiveRefresh() { if (_liveTimer) { clearInterval(_liveTimer); _liveTimer = null; } _liveSeq++; }
  function showLiveError(msg) { if (!liveError) return; liveError.textContent = msg; liveError.classList.remove("hidden"); }
  function openLive() {
    showStep("live");
    liveError?.classList.add("hidden");
    refreshLive(true);
    stopLiveTimerOnly();
    _liveTimer = setInterval(() => refreshLive(false), 20_000);
  }
  function stopLiveTimerOnly() { if (_liveTimer) { clearInterval(_liveTimer); _liveTimer = null; } }
  liveBtn?.addEventListener("click", (e) => { e.currentTarget.blur(); if (_opBusy > 0) return; openLive(); });
  liveBack?.addEventListener("click", () => { stopLiveRefresh(); showStep("name"); });

  // مباريات أصدقائي من حضورهم (يلعبون أو يشاهدون — بكود مباراة جارية): تُضاف أولاً ولو كانت أقدم من الثلاثين
  async function friendsLive() {
    const fr = await readMyFriends();
    const out = [];
    await Promise.all(Object.entries(fr).map(async ([uid, f]) => {
      if (!f || typeof f !== "object") return;
      const p = await readPresenceOnce(uid);
      const code = presenceCode(p);
      if (code) out.push({ uid, name: typeof f.name === "string" ? f.name : "صديق", state: p.state, code });
    }));
    return out;
  }
  const minutesAgo = (t) => {
    const m = Math.max(0, Math.floor((onlineManager.serverNow() - t) / 60_000));
    return m < 1 ? "بدأت للتوّ" : m === 1 ? "منذ دقيقة" : m === 2 ? "منذ دقيقتين" : m <= 10 ? `منذ ${m} دقائق` : `منذ ${m} دقيقة`;
  };
  const clip = (s, n = 16) => { s = typeof s === "string" ? s : ""; return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  async function refreshLive(first) {
    // (مراجعة 2ب L2) الشاشة لم تعد ظاهرة (خرج منها بغير "رجوع" — تحدي اليوم يخفي شاشة الأونلاين مباشرة): يتوقف التحديث
    if (!stepLive || stepLive.classList.contains("hidden") || onlineScreen.classList.contains("hidden")) { stopLiveRefresh(); return; }
    const seq = ++_liveSeq;
    if (first) { liveLoading?.classList.remove("hidden"); liveEmpty?.classList.add("hidden"); if (liveList) liveList.innerHTML = ""; }
    let entries = [], friends = [];
    try { [entries, friends] = await Promise.all([listLiveMatches(LIVE_LIMIT).catch(() => []), friendsLive().catch(() => [])]); } catch {}
    if (seq !== _liveSeq) return;
    const byCode = new Map(entries.map(e => [e.code, e]));
    // مباريات أصدقائي الأقدم من الثلاثين: مدخلها وحده
    const missing = [...new Set(friends.map(f => f.code))].filter(c => !byCode.has(c));
    const extra = await Promise.all(missing.map(c => getLiveEntry(c)));
    if (seq !== _liveSeq) return;
    extra.forEach(e => { if (e) byCode.set(e.code, e); });
    const all = [...byCode.values()];
    // حيّة؟ (نبض حديث، وإلا حالة الغرفة — المنتهية يُمحى مدخلها) — بالتوازي
    const states = await Promise.all(all.map(e => liveMatchState(e.code).catch(() => "stale")));
    if (seq !== _liveSeq) return;
    const alive = all.filter((e, i) => states[i] === "alive");
    const friendOf = new Map();
    friends.forEach(f => { const a = friendOf.get(f.code) || []; a.push(f); friendOf.set(f.code, a); });
    // الترتيب (قرار 5): مباريات أصدقائي أولاً، ثم الأحدث — عدد المشاهدين معروض لا مرتِّب (لا يُتحقّق منه)
    alive.sort((a, b) => (friendOf.has(b.code) - friendOf.has(a.code)) || ((b.t || 0) - (a.t || 0)));
    liveLoading?.classList.add("hidden");
    renderLive(alive.slice(0, LIVE_LIMIT + friendOf.size), friendOf);
  }
  function renderLive(list, friendOf) {
    if (!liveList) return;
    liveList.innerHTML = "";
    liveEmpty?.classList.toggle("hidden", list.length > 0);
    for (const e of list) {
      const seats = Object.values(e.p || {}).filter(x => x && typeof x === "object").sort((a, b) => (a.s || 0) - (b.s || 0));
      const card = document.createElement("button");
      card.type = "button";
      card.className = "live-card" + (friendOf.has(e.code) ? " friend" : "");
      card.dataset.code = e.code;
      const left = document.createElement("div");
      const names = document.createElement("div");
      names.className = "live-names";
      seats.forEach((x, i) => {
        if (i) { const vs = document.createElement("span"); vs.className = "vs"; vs.textContent = seats.length > 2 ? "·" : "ضد"; names.appendChild(vs); }
        const sp = document.createElement("span"); sp.textContent = clip(x.n);
        const col = Array.isArray(config.colors) ? config.colors[(x.s || 1) - 1] : null;   // بلون مقعده كما على اللوحة
        if (typeof col === "string") sp.style.color = col;
        names.appendChild(sp);
      });
      const meta = document.createElement("div");
      meta.className = "live-meta";
      const kind = e.k === "m" ? `جماعي ${seats.length}` : "ثنائي";
      meta.textContent = `${kind} · ${e.rows}×${e.cols} · ${typeof e.t === "number" ? minutesAgo(e.t) : ""}${typeof e.w === "number" && e.w > 0 ? ` · 👁️ ${e.w}` : ""}`;
      left.appendChild(names); left.appendChild(meta);
      const fr = friendOf.get(e.code);
      if (fr) {
        const fl = document.createElement("div");
        fl.className = "live-friend";
        fl.textContent = "⭐ " + fr.map(f => `${clip(f.name, 12)} ${f.state === "watching" ? "يشاهد" : "يلعب"}`).join("، ");
        left.appendChild(fl);
      }
      const go = document.createElement("span");
      go.className = "live-watch";
      go.textContent = "👁️ شاهد";
      card.appendChild(left); card.appendChild(go);
      card.addEventListener("click", async (ev) => {
        ev.currentTarget.blur();
        if (_opBusy > 0 || _spectateLoading) return;
        stopLiveRefresh();
        await spectateCode(e.code, "live");
      });
      liveList.appendChild(card);
    }
  }

  joinRoomBtn?.addEventListener("click", async () => {
    if (_opBusy > 0) return;
    const name = getPlayerName(); if (!name) return;
    const code = normalizeRoomCode(roomCodeInput.value);   // 3.3ج-6: بأي حالة حروف، بالشرطة أو بدونها
    if (!isJoinableRoomCode(code)) { showError(BAD_CODE); return; }
    joinRoomBtn.disabled = true;
    _opBusy++;
    let offer = null;
    try {
      // نكشف نوع الغرفة أولاً (ثنائية أو جماعية)
      const roomType = await onlineManager.getRoomType(code);
      if (roomType === "multi") {
        // انضمام لغرفة جماعية
        const res = await onlineManager.joinMultiRoom(code, name);
        _isMultiHost = false;
        multiCodeDisplay.textContent = formatRoomCode(code);
        setupMultiLobby();
        showStep("multiLobby");
      } else {
        // انضمام لغرفة ثنائية (المسار القديم)
        const roomData = await onlineManager.joinRoom(code, name);
        config.rows = roomData.cfg.rows; config.cols = roomData.cfg.cols;
        config.players = 2; config.online = true; config.onlinePlayerNum = 2;
        const oppName = roomData.p1name || "اللاعب 1";
        config.onlinePlayerNames = { 1: oppName, 2: name };
        onlineMyName.textContent  = name;
        onlineOppName.textContent = oppName;
        showStep("playing");
        launchOnlineGame(2, onlineTurnInd, onGameStart);
      }
    } catch (e) { offer = { code, msg: e.message }; }
    finally { joinRoomBtn.disabled = false; _opBusy--; }
    // 2ب (قرار 10-و): كود مباراة بدأت — نعرض مشاهدتها؛ وإلا رسالة الانضمام كما كانت
    if (offer && !(await offerWatchStarted(offer.code))) showError(offer.msg);
  });

  // ── مطابقة عشوائية (زي السنوكر) ─────────────────────────────
  // ═══ العشوائي: اختيار العدد أولاً (2 = ثنائي / 3-4 = جماعي) ═══
  const stepRandomCount  = document.getElementById("online-step-random-count");
  const randomCountChips = document.getElementById("random-count-chips");
  const randomSearchStart= document.getElementById("random-search-start");
  const randomCountBack  = document.getElementById("random-count-back");
  let _randomWanted = 2;      // العدد المختار
  let _isMultiSearch = false; // هل البحث الجاري جماعي؟
  let _fullRoom = null;       // { code, room }: غرفة بحثي اكتملت ولم تبدأ بعد (v41.1)
  let _fullStarting = null;   // كود غرفة بدؤها جارٍ
  let _fullBackup = null;     // كود غرفة ننتظر أن يبدأها صاحبها

  function buildRandomCountChips() {
    if (!randomCountChips) return;
    randomCountChips.innerHTML = "";
    [2, 3, 4].forEach(n => {
      const chip = document.createElement("button");
      chip.className = "chip" + (n === _randomWanted ? " active" : "");
      chip.textContent = n === 2 ? "لاعبان" : `${n} لاعبين`;
      chip.addEventListener("click", (e) => {
        e.currentTarget.blur();
        _randomWanted = n;
        buildRandomCountChips();
      });
      randomCountChips.appendChild(chip);
    });
  }

  randomMatchBtn?.addEventListener("click", () => {
    const name = getPlayerName(); if (!name) return;
    buildRandomCountChips();
    showStep("randomCount");
  });
  randomCountBack?.addEventListener("click", () => showStep("name"));

  randomSearchStart?.addEventListener("click", async () => {
    if (_opBusy > 0) return;   // إنشاء غرفة أو انضمام لم ينتهِ بعد: لا بحث فوقه
    if (_randomWanted === 2) await startDuoRandomSearch();
    else await startMultiRandomSearch(_randomWanted);
  });

  // ── البحث الثنائي (المنطق السابق كما هو) ─────────────────────
  async function startDuoRandomSearch() {
    const name = getPlayerName(); if (!name) return;
    _isMultiSearch = false;
    try {
      const gridSize = +document.getElementById("grid-size").value;
      config.rows = config.cols = gridSize;
      config.players = 2; config.online = true;

      // لو انضممنا كخصم لغرفة موجودة، نبدأ فوراً كلاعب 2
      onlineManager.onOpponentJoined(oppName => {
        // هذا يُستدعى لو كنا مضيفين وانضم إلينا خصم
        config.onlinePlayerNames = { 1: name, 2: oppName };
        config.onlinePlayerNum = 1;
        onlineMyName.textContent  = name;
        onlineOppName.textContent = oppName;
        showStep("playing");
        launchOnlineGame(1, onlineTurnInd, onGameStart);
      });

      showStep("searching");
      searchingText.textContent = `جارٍ البحث عن خصم بلوحة ${gridSize}×${gridSize}...`;
      _aiSuggestDismissed = false; _lastLobbyCount = 1; stopLoneWaitTimer(); startLoneWaitTimer();

      const result = await onlineManager.findRandomMatch(config, name);
      // أُلغي البحث وهو جارٍ (زر الإلغاء أو مغادرة): الواجهة رجعت للقائمة، ولا غرفة ولا مباراة لنا (v35.8)
      if (!result || result.role === "cancelled") return;
      // مراقبة الانقطاع أثناء البحث الثنائي — نفس منطق الجماعي
      onlineManager.onConnectionChange(async (connected) => {
        if (connected) return;
        const searching = !stepSearching?.classList.contains("hidden");
        if (!searching) return;
        stopSearchCountdown(); stopLoneWaitTimer();
        showLeaveToast("📴 انقطع اتصالك — سنبحث لك من جديد عند عودة الشبكة");
        try { await onlineManager.cancelRandomMatch(); } catch {}
        try { await onlineManager.leaveRoom(); } catch {}
        showStep("randomCount");
      });

      if (result.role === "guest") {
        // انضممنا لخصم موجود — نبدأ كلاعب 2 فوراً
        config.rows = result.cfg.rows; config.cols = result.cfg.cols;
        config.players = 2; config.online = true; config.onlinePlayerNum = 2;
        const oppName = result.p1name || "الخصم";
        config.onlinePlayerNames = { 1: oppName, 2: name };
        onlineMyName.textContent  = name;
        onlineOppName.textContent = oppName;
        showStep("playing");
        launchOnlineGame(2, onlineTurnInd, onGameStart);
      } else {
        // أنشأنا غرفة عامة — ننتظر خصماً (onOpponentJoined سيتكفّل بالبدء)
        searchingText.textContent = `بانتظار خصم بلوحة ${gridSize}×${gridSize}...`;
      }
    } catch (e) {
      showError(e.message || "تعذّر البحث عن خصم");
      showStep("name");
    }
  }

  // ── البحث الجماعي العشوائي (3-4) ─────────────────────────────
  const SEARCH_WAIT_SEC = 20;   // مهلة الانتظار قبل عرض الموافقة بعدد ناقص (قابلة للضبط)
  const APPROVAL_SEC    = 15;   // مهلة الرد على نافذة الموافقة
  let _searchTimerId = null, _searchLeft = 0, _approvalTimerId = null, _approvalOpen = false;
  let _staleFixing = false;       // حارس: إعادة كتابة ختم منقضٍ جارية (لا نكرّرها)
  let _myApprovalDecision = null; // قرارنا في الجولة الحالية
  let _approvalRequested = false;  // حارس: طلبنا فتح جولة ولم تصل الحالة بعد
  let _lastApprovalState = null;   // آخر حالة جولة (لحسم المهلة)

  function stopSearchCountdown() {
    if (_searchTimerId) { clearInterval(_searchTimerId); _searchTimerId = null; }
    searchCountdownEl?.classList.add("hidden");
  }

  // عدّاد الانتظار: يُحسب من ختم زمني مشترك (waitStartedAt) فيكون موحّداً عند الجميع
  function startSearchCountdown(wanted, startedAt) {
    if (_searchTimerId) return;
    // لا نُظهر العنصر مسبقاً: يظهر فقط حين يُحسب رقم صالح (وإلا يومض نص قديم كـ"⏳ 1")
    const tickFn = async () => {
      // عدّاد **المجموعة** فقط: صرنا وحيدين؟ يتوقّف (الوحيد لا عدّاد له)
      if (_lastLobbyCount < 2) { stopSearchCountdown(); return; }
      const started = _waitStartedAt;
      // لم يصل الختم المشترك بعد → نخفي العدّاد بدل عرض رقم مضلّل يُعيد من 20
      if (typeof started !== 'number') { searchCountdownEl?.classList.add("hidden"); return; }
      // ختم منقضٍ من دورة سابقة؟ لا نفتح تصويتاً به — المسؤول يكتب ختماً جديداً (20 كاملة)
      // (كان يقطع عدّ الطرف الآخر ويفتح التصويت فوراً بعدد ناقص)
      const nowSrv = onlineManager.serverNow?.() || Date.now();
      if ((nowSrv - started) > (SEARCH_WAIT_SEC + 2) * 1000) {
        searchCountdownEl?.classList.add("hidden");   // لا رقم حتى يصل الختم الجديد
        if (isRoomOwner() && !_staleFixing) {
          _staleFixing = true;                          // كتابة واحدة حتى لو تتالت النبضات
          try {
            const v = await onlineManager.markWaitStart(true);
            if (typeof v === 'number') _waitStartedAt = v;
          } finally { _staleFixing = false; }
        }
        return;
      }
      searchCountdownEl?.classList.remove("hidden");
      const elapsed = Math.max(0, (onlineManager.serverNow() - started) / 1000);
      const left = Math.max(0, Math.ceil(SEARCH_WAIT_SEC - elapsed));
      // لا نعرض "0" أبداً — نُخفي بهدوء عند بلوغ النهاية (الوميض مزعج بلا فائدة)
      if (searchCountdownEl) {
        if (left > 0) {
          searchCountdownEl.classList.remove("hidden");
          searchCountdownEl.textContent = `⏳ ${left}`;
        } else {
          searchCountdownEl.classList.add("hidden");
        }
      }
      if (left <= 0) {
        stopSearchCountdown();
        searchCountdownEl?.classList.add("hidden");
        // فتح جولة الموافقة مرة واحدة فقط (حارس محلي يمنع إعادة الفتح قبل وصول الحالة من الشبكة)
        if (isRoomOwner() && !_approvalOpen && !_approvalRequested) {
          // العدد الحقيقي من القائمة (لا افتراض بـ2 — كان يفتح التصويت بلاعب واحد)
          const rej = rejectedNums();
          const cnt = Object.values(_lobbyPlayers || {})
            .filter(p => p && typeof p.num === 'number' && !rej.includes(p.num)).length;
          if (cnt >= 2 && cnt < wanted) {
            _approvalRequested = true;
            await onlineManager.startApprovalRound(cnt, wanted, rejectedNums());
          }
        }
      }
    };
    // 4 مرات بالثانية (كساعة المباراة): بـ500مل كان جهازان يعبران حدّ الثانية بفارق
    // يصل لنصف ثانية فيظهر 20 عند أحدهما و19 عند الآخر رغم نفس الختم
    // (يُحفظ رقمه قبل أول عدّة: قد توقفه هي، أو تكتب ختماً فيُستدعى هذا من داخلها — كان يبقى عدّاد لا يُمحى)
    _searchTimerId = setInterval(tickFn, 250);
    tickFn();
  }

  // ── نافذة الموافقة المتزامنة ───────────────────────────────
  function renderApproval(a) {
    _lastApprovalState = a;
    if (!a || !approvalModal) return;
    if (!_isMultiSearch) return; // لسنا في بحث — نتجاهل أي حالة قديمة
    // نتجاهل جولة موافقة بدأت قبل بحثنا الحالي (بقايا جولة سابقة → وميض نافذة قديمة)
    if (typeof a.startedAt === 'number' && _searchStartedAt && a.startedAt < _searchStartedAt) return;
    // جولة ميتة (تجاوزت مهلتها بوضوح): نتجاهلها وننظّفها بدل أن تحبس الجميع
    if (a.state === "asking" && typeof a.startedAt === 'number') {
      const age = (onlineManager.serverNow?.() || Date.now()) - a.startedAt;
      if (age > 25000) {
        closeApproval();
        if (isRoomOwner()) onlineManager.clearApprovalState();
        return;
      }
    }
    if (a.state === "asking") {
      _approvalOpen = true;
      stopSearchCountdown();
      _approvalRequested = false;
      approvalModal.classList.remove("hidden");
      if (approvalAccept) { approvalAccept.disabled = false; approvalAccept.textContent = "✅ العب بالعدد الموجود"; }
      if (approvalNote) approvalNote.textContent = "";
      if (approvalTitle) approvalTitle.textContent = `👥 توفّر ${a.available} من ${a.wanted} — تلعب؟`;
      // قائمة اللاعبين بحالاتهم الحيّة
      const names = config.onlinePlayerNames || {};
      const decisions = a.decisions || {};
      if (approvalPlayers) {
        const presentInLobby = Object.values(_lobbyPlayers || {})
          .map(p => p.num).filter(n => typeof n === 'number');
        approvalPlayers.innerHTML = Object.keys(decisions)
          .filter(k => decisions[k] != null)
          .filter(k => !presentInLobby.length || presentInLobby.includes(Number(k)))
          .sort((x,y)=>Number(x)-Number(y)).map(num => {
          const d = decisions[num];
          const icon = d === "accepted" ? "✅" : d === "rejected" ? "❌" : "⏳";
          const cls  = d === "accepted" ? "accepted" : d === "rejected" ? "rejected" : "";
          const nm   = _lobbyNames[num] || names[num] || `لاعب ${num}`;
          // v36.0 (1.10): أسماء اللاعبين نص لا شيفرة
          return `<div class="approval-player ${esc(cls)}"><span>${esc(nm)}</span><span class="ap-state">${esc(icon)}</span></div>`;
        }).join("");
      }
      startApprovalTimer();
      // المنشئ يقيّم النتيجة
      if (isApprovalOwner(a)) evaluateApproval(a);
    } else if (a.state === "confirmed") {
      closeApproval();
      // ملاحظة: لا نحرّر المنتظرين قبل البدء — وإلا يدخلون مباراة لم يصوّتوا عليها.
      // المباراة تبدأ بالمصوّتين فقط، ثم يُحرَّر المنتظرون ليبدأوا دورة بحث جديدة.
      if (isRoomOwner()) {
        const votersNums = Object.keys(a.decisions || {})
          .filter(k => a.decisions[k] === "accepted")
          .map(Number);
        onlineManager.startMultiGame(votersNums);
      }
    } else if (a.state === "cancelled") {
      closeApproval();
      // من رفض لا يبقى في المجموعة: يغادر البحث فعلياً (وإلا يظل اسمه وتنتظره الجولات)
      const myNum = onlineManager.playerNum;
      const myDecision = (a.decisions || {})[myNum];
      if (myDecision === "rejected" || _myApprovalDecision === "rejected") {
        _isMultiSearch = false;
        stopSearchCountdown(); stopLoneWaitTimer();
        onlineManager.leaveRoom().finally(() => showStep("randomCount"));
        return;
      }
      // قرار: نبقى في **مرحلة التصويت** ونعيد 15 ثانية كاملة بالعدد المتبقي
      // (لا رجوع للـ20 — لم ينضم أحد ولم نعد لمرحلة التجميع)
      // نحسب كل شيء صراحةً من الجولة الملغاة نفسها — لا من حالة محفوظة قد تتقادم:
      // الراحلون = من رفض (قد لا تكون مغادرتهم وصلت بعد)، والباقون = الحاضرون عداهم
      const gone = Object.keys(a.decisions || {})
        .filter(k => a.decisions[k] === "rejected").map(Number);
      const stay = Object.values(_lobbyPlayers || {})
        .filter(p => p && typeof p.num === 'number' && !gone.includes(p.num));
      const cnt = stay.length;
      const leaders = leaderNums(gone);
      const iLead = leaders.length > 0 && onlineManager.playerNum === Math.min(...leaders);
      // ننسى الجولة الملغاة: بقاؤها يُبقي رفضها سارياً فيُستبعد من يعود بنفس المقعد
      _lastApprovalState = null;
      _myApprovalDecision = null;
      if (iLead) {
        onlineManager.releaseWaitingPlayers();
        setTimeout(async () => {
          if (!_isMultiSearch) return;
          let opened = false;
          if (cnt >= 2 && cnt < _randomWanted) {
            // الجولة الجديدة تكتب فوق الملغاة مباشرة (لا مسح قبلها): المسح كان يترك
            // لحظة "بلا جولة" يعود فيها عدّاد التجميع فيومض "20" قبل التصويت الجديد
            _approvalRequested = false;
            const res = await onlineManager.startApprovalRound(cnt, _randomWanted, gone);
            opened = (res === "opened" || res === "already-asking");
          }
          if (!opened) {
            await onlineManager.clearRoundState();
            if (cnt >= 2) {
              // مجموعة ما زالت قائمة لكن الجولة لم تُفتح → دورة تجميع جديدة (20 كاملة)
              // (مثلاً: ظننّا الباقين اثنين لكن الجولة رفضت "عدد غير كافٍ")
              const fresh = await onlineManager.markWaitStart(true);
              _waitStartedAt = (typeof fresh === 'number') ? fresh : null;
              await new Promise(r => setTimeout(r, 250));   // مهلة انتشار قصيرة
              stopSearchCountdown();
              startSearchCountdown(_randomWanted);
            } else {
              // بقينا وحيدين → لا عدّاد: ننتظر انضمام أحد (بديل الكمبيوتر يظهر بعد 20ث)
              _waitStartedAt = null;
              stopSearchCountdown();
            }
          }
        }, 400);
      }
      showLeaveToast(cnt >= 2
        ? "↩️ تغيّر العدد — تصويت جديد بالعدد المتبقي"
        : "↩️ غادر البقية — نواصل البحث لك");
    }
  }

  function startApprovalTimer() {
    if (_approvalTimerId) return;
    _myApprovalDecision = null; // قرارنا في هذه الجولة (لا نسمح للمهلة بدهسه)
    // المتبقّي يُحسب من ختم بدء الجولة المشترك (approval.startedAt) بدل عدّ محلي
    // وإلا يختلف العدّاد بين الأجهزة حسب لحظة وصول الحالة
    const leftNow = () => {
      const st = _lastApprovalState?.startedAt;
      if (typeof st === 'number' && onlineManager.serverNow) {
        const el = Math.max(0, (onlineManager.serverNow() - st) / 1000);
        return Math.max(0, Math.ceil(APPROVAL_SEC - el));
      }
      return null;
    };
    let left = leftNow() ?? APPROVAL_SEC;
    if (approvalTimer) { approvalTimer.textContent = `⏳ ${left}`; approvalTimer.classList.remove("low"); }
    _approvalTimerId = setInterval(() => {
      const sync = leftNow();
      left = (sync !== null) ? sync : Math.max(0, left - 1);
      if (approvalTimer) {
        approvalTimer.textContent = `⏳ ${left}`;
        approvalTimer.classList.toggle("low", left <= 5);
      }
      if (left <= 0) {
        clearInterval(_approvalTimerId); _approvalTimerId = null;
        // لم نرد في الوقت = رفض — إلا إذا كنّا قد قرّرنا فعلاً (لا ندهس الموافقة)
        // ونحفظه محلياً: لو وصلت حالة الإلغاء قبل تسجيل رفضنا، نغادر رغم ذلك
        if (!_myApprovalDecision) {
          _myApprovalDecision = "rejected";
          onlineManager.setApprovalDecision("rejected");
        }
        // حسم زمني مضمون: المسؤول ينهي الجولة بمن ردّ فعلاً بعد مهلة قصيرة
        // (من لم يردّ — بما فيهم من غادر — يُعتبر رافضاً حكماً، فلا انتظار لقرار لن يأتي)
        setTimeout(() => resolveApprovalDeadline(), 1200);
        // شبكة أمان: لو لم يحسمها المسؤول (غادر مثلاً) يحسمها أي موافق بعد 3 ثوانٍ
        setTimeout(() => resolveApprovalDeadline(true), 4000);
      }
    }, 500);
  }

  // حسم الجولة عند انتهاء المهلة (يقوم به مسؤول الجولة)
  async function resolveApprovalDeadline(rescue = false) {
    if (!_approvalOpen || !_lastApprovalState) return;
    const a = _lastApprovalState;
    if (a.state !== "asking") return;
    // الوضع العادي: المسؤول فقط. وضع الإنقاذ: أي لاعب وافق (لو تعطّل المسؤول أو غادر)
    if (!rescue && !isApprovalOwner(a)) return;
    if (rescue && _myApprovalDecision !== "accepted") return;
    const raw = a.decisions || {};
    const accepted = Object.keys(raw).filter(k => raw[k] === "accepted").map(Number);
    // نحتاج ≥2 موافقين فعليين لبدء المباراة، وإلا نلغي ونعيد السؤال بالحاضرين
    if (accepted.length >= 2) {
      await onlineManager.closeApprovalRound("confirmed");
    } else {
      // الإلغاء يكفي: فرع "cancelled" عند القائد يتولّى الخطوة التالية (مسار واحد)
      await onlineManager.closeApprovalRound("cancelled");
    }
  }

  function closeApproval() {
    _approvalOpen = false;
    _approvalRequested = false;
    if (_approvalTimerId) { clearInterval(_approvalTimerId); _approvalTimerId = null; }
    approvalModal?.classList.add("hidden");
  }

  // فتح جولة موافقة جديدة بالعدد الفعلي — يقوم بها المنشئ، أو أصغر رقم حاضر لو غادر المنشئ
  // المسؤول عن قرارات الغرفة: أصغر رقم حاضر (من قائمة اللوبي)
  // من رفض الجولة الحالية لا يُعدّ مسؤولاً (وإلا يفتح جولات لا يشارك فيها)
  function rejectedNums() {
    // الرفض يسري على الجولة الحيّة فقط — جولة ملغاة/منتهية لا يبقى رفضها
    // (بقاؤه كان يستبعد من يعود لاحقاً بنفس المقعد فلا يدخل التصويت)
    const a = _lastApprovalState;
    if (!a || a.state !== "asking") return [];
    if (typeof a.startedAt === 'number'
        && ((onlineManager.serverNow?.() || Date.now()) - a.startedAt) > 25000) return [];
    const d = a.decisions || {};
    return Object.keys(d).filter(k => d[k] === "rejected").map(Number);
  }
  // من يقود الغرفة: أصغر مقعد حاضر، ليس رافضاً، وليس "منتظراً" (دخل أثناء تصويت
  // ولا يرى جولته). احتياط: إن لم يبقَ غير المنتظرين، يقودون هم.
  function leaderNums(rej) {
    const all = Object.values(_lobbyPlayers || {})
      .filter(p => p && typeof p.num === 'number' && !rej.includes(p.num));
    const active = all.filter(p => !p.waiting);
    return (active.length ? active : all).map(p => p.num);
  }
  function isRoomOwner() {
    const nums = leaderNums(rejectedNums());
    if (!nums.length) return false;
    return onlineManager.playerNum === Math.min(...nums);
  }

  // المسؤول عن تقييم جولة موافقة بعينها: أصغر رقم **حاضر فعلاً**
  // (لا نعتمد على أرقام الجولة وحدها — قد تحمل لاعباً غادر فيتعطّل الحسم)
  function isApprovalOwner(a) {
    const d = a?.decisions || {};
    const rej = Object.keys(d).filter(k => d[k] === "rejected").map(Number);
    const present = leaderNums(rej);
    if (present.length) return onlineManager.playerNum === Math.min(...present);
    // احتياط: لا قائمة لوبي بعد → نعتمد أرقام الجولة (نستبعد الرافضين كذلك)
    if (!d || !Object.keys(d).length) return false;
    const nums = Object.keys(d)
      .filter(k => d[k] != null && d[k] !== "rejected")
      .map(Number).filter(n => !isNaN(n));
    if (!nums.length) return false;
    return onlineManager.playerNum === Math.min(...nums);
  }

  // المنشئ: هل وافق الجميع؟ أو رفض أحدهم؟
  async function evaluateApproval(a) {
    // نتجاهل: الفجوات (تحويل Firebase لمصفوفة) + قرارات لاعبين غادروا فعلاً
    const presentNums = Object.values(_lobbyPlayers || {})
      .map(p => p.num).filter(n => typeof n === 'number');
    const raw = a.decisions || {};
    const d = Object.keys(raw)
      .filter(k => raw[k] != null)
      .filter(k => !presentNums.length || presentNums.includes(Number(k)))
      .map(k => raw[k]);
    if (!d.length) return;
    if (d.some(x => x === "rejected")) {
      // الإلغاء يكفي: فرع "cancelled" عند القائد يعيد السؤال (مسار واحد لا مساران)
      await onlineManager.closeApprovalRound("cancelled");
    } else if (d.every(x => x === "accepted")) {
      // كل الحاضرين وافقوا → نبدأ ما دام هناك لاعبان فأكثر
      // (لا نقارن بـ a.available لأنها لقطة قديمة قد تشمل لاعباً غادر بعد فتح الجولة)
      const acceptedNums = Object.keys(raw)
        .filter(k => raw[k] === "accepted")
        .filter(k => !presentNums.length || presentNums.includes(Number(k)));
      if (acceptedNums.length < 2) {
        await onlineManager.closeApprovalRound("cancelled");
        return;
      }
      await onlineManager.closeApprovalRound("confirmed");
    }
  }

  // عدّ تنازلي قصير قبل بدء المباراة (تشويق)
  function runStartCountdown(cb) {
    if (!startCountdownEl || !startCountdownNum) { cb(); return; }
    let n = 3;
    startCountdownEl.classList.remove("hidden");
    startPresenceSync();   // 3-2-1 قبل البدء = "في مباراة" (مراجعة v35.9)
    startCountdownNum.textContent = n;
    const id = setInterval(() => {
      n--;
      if (n > 0) {
        startCountdownNum.textContent = n;
        startCountdownNum.style.animation = 'none'; void startCountdownNum.offsetWidth;
        startCountdownNum.style.animation = '';
      } else {
        clearInterval(id);
        startCountdownEl.classList.add("hidden");
        cb();
      }
    }, 900);
  }

  approvalAccept?.addEventListener("click", (e) => {
    e.currentTarget.blur();
    _myApprovalDecision = "accepted";
    onlineManager.setApprovalDecision("accepted");
    e.currentTarget.disabled = true;
    e.currentTarget.textContent = "✅ وافقت";
    if (approvalNote) approvalNote.textContent = "بانتظار قرار البقية...";
  });
  approvalReject?.addEventListener("click", async (e) => {
    e.currentTarget.blur();
    await onlineManager.setApprovalDecision("rejected");
    closeApproval();
    _isMultiSearch = false;
    await onlineManager.leaveRoom();
    showStep("randomCount");
  });

  async function startMultiRandomSearch(wanted) {
    const name = getPlayerName(); if (!name) return;
    // تنظيف إلزامي: أي غرفة سابقة نغادرها ونلغي اشتراكاتها قبل بدء بحث جديد
    // (يمنع وصول تحديثات غرفة قديمة: وميض، تجديد عدّاد، وبقاء اسمنا شبحاً فيها)
    try { if (onlineManager.roomCode) await onlineManager.leaveRoom(); } catch {}
    _isMultiSearch = true;
    // تصفير حالة الموافقة/الانتظار المحلية (بحث جديد نظيف)
    // مهم: نصفّر أيضاً حالة الجولة السابقة — بقاؤها يجعل rejectedNums() تستبعدنا
    // في البحث الجديد فلا يُضبط ختم الانتظار ولا يعمل العدّاد (انتظار لا نهائي)
    _approvalOpen = false; _waitStartedAt = null; _lastLobbyCount = 0; _lobbyNames = {};
    _lastApprovalState = null; _approvalRequested = false; _myApprovalDecision = null;
    _waitGuardRound = null;
    _lobbyPlayers = {};
    _searchStartedAt = onlineManager.serverNow ? onlineManager.serverNow() : Date.now();
    stopSearchCountdown(); closeApproval();
    _aiSuggestDismissed = false; stopLoneWaitTimer(); startLoneWaitTimer();
    try {
      const gridSize = +document.getElementById("grid-size").value || 4;
      config.rows = config.cols = gridSize;

      showStep("searching");
      searchingText.textContent = `جارٍ البحث عن لاعبين (${wanted} لاعبين، لوحة ${gridSize}×${gridSize})...`;

      // تحديث حي: الأسماء المنضمّة + العدد + بدء تلقائي عند الاكتمال (المنشئ يقرر)
      onlineManager.onLobbyUpdate((players, room) => {
        // آلة البحث تعمل في مرحلة البحث فقط: بعد بدء المباراة كانت تستمر خفيةً مع كل
        // حركة (أختام وعدّادات وكتابات، وحتى فتح جولة تصويت داخل مباراة جارية)
        _fullRoom = null;
        if (!_isMultiSearch || (room && room.status && room.status !== "lobby")) return;
        const list = Object.values(players || {}).sort((a, b) => a.num - b.num);
        const count = list.length;
        const max = room?.maxPlayers || wanted;
        _lastLobbyCount = count;
        _lobbyPlayers = players || {};
        if (count > 1) stopLoneWaitTimer(); else startLoneWaitTimer();
        // نحتفظ بالختم السابق إن لم يصل ختم من الغرفة بعد (العدّاد يكمل ولا يعيد من 20)
        if (typeof room?.waitStartedAt === 'number') _waitStartedAt = room.waitStartedAt;
        _lobbyNames = {};
        list.forEach(p => { _lobbyNames[p.num] = p.name; });
        if (!_approvalOpen) {
          // v36.0 (1.10): كل اسم وعدد يُهرَّب (الأسماء و maxPlayers يكتبها غيرنا في الغرفة)
          const names = list.map(p => `✓ ${esc(p.name)}`).join("<br>");
          // النص يصدق مع الحالة: وحدنا = "نبحث عن لاعبين" لا "بانتظار البقية"
          searchingText.innerHTML = (count <= 1)
            ? `🔍 نبحث عن لاعبين...<br><span class="search-names">${names}</span>`
            : `👥 انضم ${esc(count)} من ${esc(max)}<br><span class="search-names">${names}</span><br>بانتظار البقية...`;
        }
        // بقيتُ وحيداً بعد مغادرة الآخرين → نواصل البحث + بديل الكمبيوتر فوراً
        if (count <= 1 && _approvalOpen) {
          closeApproval();
          if (isRoomOwner()) onlineManager.clearApprovalState();
          showAISuggestNow(`↩️ غادر بقية اللاعبين — نواصل البحث لك<br><span class="search-names">👥 ${esc(count)} من ${esc(max)}</span>`);
        }
        // التصويت مغلق: لا نعيد فتح الجولة عند تغيّر العدد (القائمة مجمّدة أثناء الـ15 ثانية)
        // من ينضم أثناءها يدخل بحالة "منتظر" ويُضمّ بعد الحسم.
        // نعرض له شاشة انتظار واضحة بدل شاشة البحث العادية
        const meWaiting = Object.values(players || {})
          .some(p => p && p.num === onlineManager.playerNum && p.waiting === true);
        // لا ننتظر جولة ميتة — نتحرّر منها ونتابع البحث عادياً
        const apRoom = room?.approval;
        // جولة حيّة = asking + حديثة + لسنا ممّن رفضها (الرافض لا يُحبس في جولته)
        const myDec = (apRoom?.decisions || {})[onlineManager.playerNum];
        // "confirmed" حيّة كذلك للمنتظر: المباراة تبدأ الآن بالمصوّتين — يبقى منتظراً حتى
        // يُزال ويبحث من جديد (لا نحرّره لحظة الحسم فيومض نص التجميع عنده)
        const apLive = !!apRoom && (apRoom.state === "asking" || apRoom.state === "confirmed")
          && typeof apRoom.startedAt === 'number'
          && ((onlineManager.serverNow?.() || Date.now()) - apRoom.startedAt) <= 25000
          && myDec !== "rejected";
        if (meWaiting && !apLive) {
          onlineManager.releaseWaitingPlayers();
          if (isRoomOwner()) onlineManager.clearApprovalState();
        }
        if (meWaiting && apLive && !_approvalOpen) {
          stopSearchCountdown(); stopLoneWaitTimer();
          searchingText.innerHTML = "👥 لاعبون يصوّتون الآن — انتظر لحظة...";
          // حماية: لو غادر المصوّتون دون حسم الجولة لا نبقى منتظرين للأبد —
          // بعد تجاوز مهلتها (26ث من بدئها) نتحرّر وننظّف الجولة الميتة
          if (_waitGuardRound !== apRoom.startedAt) {
            _waitGuardRound = apRoom.startedAt;
            const roomAtGuard = onlineManager.roomCode;
            const ms = Math.max(1000, apRoom.startedAt + 26000 - (onlineManager.serverNow?.() || Date.now()));
            setTimeout(() => {
              if (!_isMultiSearch || _approvalOpen || onlineManager.roomCode !== roomAtGuard) return;
              const stillWaiting = Object.values(_lobbyPlayers || {})
                .some(p => p && p.num === onlineManager.playerNum && p.waiting === true);
              if (stillWaiting && _waitGuardRound === apRoom.startedAt) {
                onlineManager.releaseWaitingPlayers();
                onlineManager.clearApprovalState();
              }
            }, ms);
          }
          return; // لا منطق تجميع/عدّاد أثناء انتظار حسم التصويت
        }
        // جولة مفتوحة ونقص العدد؟ نزيل قرارات من غادر فوراً (لا ننتظر قراراً لن يأتي)
        if (_approvalOpen && _lastApprovalState?.decisions && isApprovalOwner(_lastApprovalState)) {
          const presentNums = list.map(p => p.num);
          Object.keys(_lastApprovalState.decisions).forEach(k => {
            if (_lastApprovalState.decisions[k] != null && !presentNums.includes(Number(k))) {
              onlineManager.pruneApprovalDecision(Number(k));
            }
          });
        }
        // ── وحيد: لا عدّاد ولا ختم (قرار المستخدم v35.1) ──
        // لا شيء يحدث عند "الصفر" للوحيد — البحث مستمر وبديل الكمبيوتر يظهر بعد 20ث.
        // وإن عدنا وحيدين بعد مجموعة: انتهت دورة التجميع → نمسح ختمها وجولتها،
        // فالمجموعة التالية تبدأ 20 كاملة (قاعدة: الـ20 تُعاد عند العودة الفعلية للتجميع)
        if (count < 2) {
          stopSearchCountdown();
          if (_waitFixTimer) { clearTimeout(_waitFixTimer); _waitFixTimer = null; }
          _waitStartedAt = null;
          if (!_approvalOpen && (typeof room?.waitStartedAt === 'number' || room?.approval)
              && isRoomOwner()) {
            onlineManager.clearRoundState();
          }
          return;
        }
        // ── مجموعة (2+) ──
        // جولة حُسمت للتوّ (ملغاة/مؤكَّدة) والخطوة التالية جارية (جولة جديدة أو بدء المباراة):
        // لا نعيد عدّاد التجميع في هذه اللحظة — كان يومض "20" بين جولتين.
        // (محدودة بعمر الجولة: بعد 25ث من بدئها تُعتبر منتهية ويعود التجميع طبيعياً)
        const apNow = room?.approval;
        const roundPending = !!apNow && apNow.state !== "asking"
          && typeof apNow.startedAt === 'number'
          && ((onlineManager.serverNow?.() || Date.now()) - apNow.startedAt) <= 25000;
        // v41.1 (فحصك 2026-12-27): اكتمل العدد — لا ختم تجميع ولا ضبط له: البدء الآن. كان الختم يُكتب هنا ويُمسح أسفله، وكتابات
        // Firebase تصل مستمعها محلياً في اللحظة نفسها، فتدور الدالة حول نفسها حتى "Maximum call stack size exceeded" (مئات الكتابات)
        const full = count >= max && room?.status === "lobby";
        // ختم التجميع يُكتب لحظة تكوّن المجموعة ويكمل عليه المنضمّون اللاحقون
        if (isRoomOwner() && !full && !_approvalOpen && !roundPending && typeof room?.waitStartedAt !== 'number') {
          onlineManager.markWaitStart();
        }
        // شبكة أمان: لو بقيت المجموعة بلا ختم (أي مسار لم نتوقّعه) نضبطه
        // — يمنع "الانتظار اللانهائي بلا عدّاد" مهما كان السبب
        const stampStale = (typeof room?.waitStartedAt === 'number')
          && ((onlineManager.serverNow?.() || Date.now()) - room.waitStartedAt) > (SEARCH_WAIT_SEC + 5) * 1000;
        if (!full && !_approvalOpen && !roundPending && (typeof room?.waitStartedAt !== 'number' || stampStale)) {
          if (!_waitFixTimer) {
            _waitFixTimer = setTimeout(() => {
              _waitFixTimer = null;
              if (_isMultiSearch && !_approvalOpen) {
                const now = onlineManager.serverNow?.() || Date.now();
                const stale = (typeof _waitStartedAt === 'number')
                  && (now - _waitStartedAt) > (SEARCH_WAIT_SEC + 5) * 1000;
                if (typeof _waitStartedAt !== 'number' || stale) {
                  onlineManager.markWaitStart(true).then(v => {
                    if (typeof v === 'number') { _waitStartedAt = v; startSearchCountdown(_randomWanted); }
                  });
                }
              }
            }, 2000);
          }
        } else if (_waitFixTimer) { clearTimeout(_waitFixTimer); _waitFixTimer = null; }
        // اكتمل العدد → بدء مباشر (حتى لو كانت نافذة الموافقة مفتوحة نلغيها)
        if (full) {
          _fullRoom = { code: onlineManager.roomCode, room };
          stopSearchCountdown();
          if (_approvalOpen) closeApproval();
          if (isRoomOwner()) startFullRoom(); else armFullBackup(list);
        } else if (roundPending) {
          stopSearchCountdown();          // انتقال بين جولتين/إلى المباراة: بلا عدّاد
        } else if (count >= 2 && !_approvalOpen) {
          startSearchCountdown(max);
        }
      });
      // استقبال حالة جولة الموافقة (الجميع)
      onlineManager.onApproval((a) => renderApproval(a));
      // مراقبة الاتصال أثناء البحث: الانقطاع هنا = خروج (قرار موثّق)
      // فبدل ترك اللاعب عالقاً بشاشة غامضة، نعيده لبحث نظيف برسالة واضحة
      onlineManager.onConnectionChange(async (connected) => {
        if (connected || !_isMultiSearch) return;
        _isMultiSearch = false;
        stopSearchCountdown(); closeApproval(); stopLoneWaitTimer();
        showLeaveToast("📴 انقطع اتصالك — سنبحث لك من جديد عند عودة الشبكة");
        try { await onlineManager.leaveRoom(); } catch {}
        showStep("randomCount");
      });
      // بدء المباراة (للجميع) — مع عدّ تنازلي قصير
      onlineManager.onMultiStart((room) => {
        _isMultiSearch = false;
        stopSearchCountdown(); closeApproval(); stopLoneWaitTimer();
        _waitStartedAt = null;
        // تنظيف حالة الموافقة حتى لا تظهر نافذة قديمة في بحث لاحق
        if (isRoomOwner()) onlineManager.clearRoundState();
        runStartCountdown(() => startMultiMatch(room));
      });
      // المنشئ غادر قبل البدء
      onlineManager.onPlayerLeft((reason) => {
        if (reason === "removed_waiting" && _isMultiSearch) {
          // كنّا منتظرين وبدأت المباراة بالمصوّتين → نبحث من جديد بدورة كاملة
          showLeaveToast("🔍 بدأت مباراتهم — نبحث لك من جديد");
          _isMultiSearch = false;
          stopSearchCountdown(); closeApproval(); stopLoneWaitTimer();
          // تنظيف كامل: إلغاء كل الاشتراكات بالغرفة القديمة قبل البحث الجديد
          // (وإلا تصلنا تحديثاتها — وميض "يصوّتون" وتجديد العدّاد مع كل حركة في مباراتهم)
          onlineManager.leaveRoom().finally(() => {
            setTimeout(() => startMultiRandomSearch(_randomWanted), 300);
          });
          return;
        }
        if (reason === "host_left" && _isMultiSearch) {
          _isMultiSearch = false;
          stopSearchCountdown(); closeApproval();
          showLeaveToast("🚪 غادر منشئ الغرفة — ابحث من جديد");
          showStep("randomCount");
        }
      });

      await onlineManager.findRandomMultiMatch(config, name, wanted);
      // الانتظار يُدار عبر onLobbyUpdate أعلاه
    } catch (e) {
      showError(e.message || "تعذّر البحث");
      showStep("name");
    }
  }

  // ── اكتمل عدد البحث الجماعي: مسح ختم التجميع وجولته ثم بدء المباراة — مرة واحدة (v41.1) ──
  // المسح يصل مستمع اللوبي في اللحظة نفسها (قبل أن يرجع) فيُستدعى هذا من داخله: الحارس يمنع التكرار. لم تبدأ بعد ثانيتين
  // (انقطاع ألغى المعاملة) والغرفة ما زالت مكتملة: نعيد (5 محاولات)
  async function startFullRoom(tries = 0) {
    const code = onlineManager.roomCode, room = _fullRoom?.room;
    if (!code || !room || _fullStarting === code) return;
    _fullStarting = code;
    if (typeof room.waitStartedAt === 'number' || room.approval) onlineManager.clearRoundState();
    try { await onlineManager.startMultiGame(null, room.maxPlayers || _randomWanted); } catch {}
    setTimeout(() => {
      if (_fullStarting === code) _fullStarting = null;
      if (tries < 4 && stillFull(code)) startFullRoom(tries + 1);
    }, 2000);
  }
  const stillFull = (code) => _isMultiSearch && _fullRoom?.code === code && onlineManager.roomCode === code;
  // صاحب الغرفة لم يبدأها (قفل هاتفه لحظة الاكتمال والخادم لم يلحظ بعد): بعد 5 ثوانٍ يبدؤها المقعد التالي، ثم من بعده.
  // البدء معاملة ذرّية: مباراة واحدة مهما تعدّد من يحاول (مراجعة v41.1)
  function armFullBackup(list) {
    const code = onlineManager.roomCode, idx = Math.max(0, list.findIndex(p => p.num === onlineManager.playerNum));
    if (_fullBackup === code) return;
    _fullBackup = code;
    setTimeout(() => { if (_fullBackup === code) _fullBackup = null; if (stillFull(code)) startFullRoom(); }, 5000 + 2000 * idx);
  }

  // ── إلغاء البحث العشوائي ────────────────────────────────────
  cancelSearchBtn?.addEventListener("click", async () => {
    // نقرة وصلت بعد أن تحوّل البحث لمباراة (شاشة البحث اختفت): لا إلغاء لمباراة بدأت (v35.8)
    if (stepSearching?.classList.contains("hidden")) return;
    await cancelSearchNow();
  });
  // إلغاء البحث الجاري (زر الإلغاء، أو قبول/إرسال دعوة صديق أثناء البحث — v35.9)
  async function cancelSearchNow() {
    stopSearchCountdown();
    stopLoneWaitTimer();
    closeApproval();
    if (_isMultiSearch) {
      _isMultiSearch = false;
      await onlineManager.leaveRoom(); // لوبي جماعي: منشئ يمسح / منضم يزيل نفسه
    } else {
      await onlineManager.cancelRandomMatch();
    }
    showStep("name");
  }

  // ── إلغاء الغرفة ─────────────────────────────────────────────
  cancelRoomBtn?.addEventListener("click", async () => {
    await onlineManager.leaveRoom();
    showStep("name");
  });

  // ── رجوع ────────────────────────────────────────────────────
  // ═══ الغرفة الجماعية (3-4 لاعبين) ═══════════════════════════
  const createMultiBtn    = document.getElementById("create-multi-btn");
  const multiCountChips   = document.getElementById("multi-count-chips");
  const multiCreateConfirm= document.getElementById("multi-create-confirm");
  const multiCountBack    = document.getElementById("multi-count-back");
  const multiCodeDisplay  = document.getElementById("multi-code-display");
  const multiCopyCode     = document.getElementById("multi-copy-code");
  const multiPlayersList  = document.getElementById("multi-players-list");
  const multiStartBtn     = document.getElementById("multi-start-btn");
  const multiWaitHint     = document.getElementById("multi-wait-hint");
  const multiLobbyLeave   = document.getElementById("multi-lobby-leave");

  let _multiMaxPlayers = 3;
  let _isMultiHost = false;

  // بناء أزرار اختيار العدد
  function buildMultiCountChips() {
    if (!multiCountChips) return;
    multiCountChips.innerHTML = "";
    [2, 3, 4].forEach(n => {
      const chip = document.createElement("button");
      chip.className = "chip" + (n === _multiMaxPlayers ? " active" : "");
      chip.textContent = `${n} لاعبين`;
      chip.addEventListener("click", (e) => {
        e.currentTarget.blur();
        _multiMaxPlayers = n;
        buildMultiCountChips();
      });
      multiCountChips.appendChild(chip);
    });
  }

  // فتح شاشة اختيار العدد
  createMultiBtn?.addEventListener("click", () => {
    const name = getPlayerName(); if (!name) return;
    buildMultiCountChips();
    showStep("multiCount");
  });
  multiCountBack?.addEventListener("click", () => showStep("name"));

  // إنشاء الغرفة الجماعية
  multiCreateConfirm?.addEventListener("click", async () => {
    if (_opBusy > 0) return;   // نقرة ثانية أثناء الإنشاء كانت تنشئ غرفتين
    const name = getPlayerName(); if (!name) return;
    try {
      const gridSize = +document.getElementById("grid-size").value || 4;
      config.rows = config.cols = gridSize;
      const { code, left } = await busyOp(() => onlineManager.createMultiRoom(config, name, _multiMaxPlayers));
      if (left || onlineManager.roomCode !== code) return;   // تُركت أثناء إنشائها (v35.9)
      _isMultiHost = true;
      multiCodeDisplay.textContent = formatRoomCode(code);
      setupMultiLobby();
      showStep("multiLobby");
    } catch (e) { showError(e.message || "تعذّر إنشاء الغرفة"); }
  });

  // إعداد اللوبي (استماع لتحديثات اللاعبين + البدء)
  function setupMultiLobby() {
    // دخول جديد للوبي: نصفّر بقايا جلسة سابقة (قائمة بتاجها القديم + زر بدء ظاهر)
    // وإلا يرى العائد لحظةً قائمته القديمة ويبقى زر البدء عنده رغم أنه لم يعد مضيفاً
    if (multiPlayersList) multiPlayersList.innerHTML = "";
    multiStartBtn?.classList.add("hidden");
    if (multiWaitHint) multiWaitHint.textContent = "";
    onlineManager.onLobbyUpdate((players, room) => {
      renderMultiPlayers(players, room);
    });
    onlineManager.onMultiStart((room) => {
      startMultiMatch(room);
    });
    // 1.9 (3.6أ): انقطعتُ في اللوبي — "نعيد الاتصال…" ثم أستعيد مقعدي (لا رجوع للقائمة ولا لوبي لا يراني فيه أحد)
    onlineManager.onPlayerLeft((reason) => {
      if (reason === "reconnecting") { if (multiWaitHint) multiWaitHint.textContent = "📶 انقطع اتصالك — نعيد الاتصال…"; return; }
      if (reason === "rejoined") { if (multiWaitHint) multiWaitHint.textContent = ""; showLeaveToast("✅ عدت للغرفة"); return; }
      if (reason === "lobby_full" || reason === "started_without_me" || reason === "host_left") {
        const msg = reason === "lobby_full" ? "😕 امتلأت الغرفة أثناء انقطاعك — اطلب كوداً جديداً"
                  : reason === "started_without_me" ? "😕 بدأت المباراة أثناء انقطاعك"
                  : "🚪 أُغلقت الغرفة";
        Promise.resolve(onlineManager.leaveRoom()).catch(() => {}).finally(() => { showStep("name"); showError(msg); });
      }
    });
  }

  // عرض اللاعبين المنضمّين
  function renderMultiPlayers(players, room) {
    if (!multiPlayersList) return;
    const list = Object.values(players || {}).sort((a, b) => a.num - b.num);
    // المضيف مخزّن في الغرفة (مصدر واحد للحقيقة) — لا يُحسب محلياً
    // (الحساب المحلي كان يجعل كل لاعب يظنّ نفسه المضيف قبل وصول القائمة الكاملة)
    const nums = list.map(p => p.num).filter(n => typeof n === 'number');
    let hostNum = (typeof room?.hostNum === 'number') ? room.hostNum : 1;
    // المضيف المسجّل غادر؟ نرشّح أنفسنا ذرّياً (يفوز واحد فقط)
    if (!nums.includes(hostNum) && nums.length) {
      onlineManager.claimHostIfVacant(nums);
      hostNum = Math.min(...nums);   // عرض مؤقت حتى تصل القيمة المعتمدة
    }
    const amHost = onlineManager.playerNum === hostNum;
    // إشعار الوراثة (مرة واحدة)
    if (amHost && !_isMultiHost) {
      _isMultiHost = true;
      showLeaveToast("👑 صرت مضيف الغرفة — يمكنك بدء المباراة");
    }
    if (!amHost) _isMultiHost = false;
    multiPlayersList.innerHTML = "";
    list.forEach(p => {
      const item = document.createElement("div");
      item.className = "multi-player-item" + (p.active === false ? " inactive" : "");
      // v36.0 (1.10): رقم المقعد واسم اللاعب من الغرفة (يكتبهما غيرنا) — نص لا شيفرة
      item.innerHTML = `<span class="mp-num">${esc(p.num)}</span><span class="mp-name">${esc(p.name)}</span>${p.num === hostNum ? '<span class="mp-host">👑</span>' : ''}`;
      multiPlayersList.appendChild(item);
    });
    const count = list.length;
    const max = room?.maxPlayers || _multiMaxPlayers;
    // زر البدء للمضيف وحده (لو ≥2 لاعبين) — ويُخفى صراحةً عند غيره
    // (كان يُضبط للمضيف فقط، فيبقى ظاهراً عند من فقد المضيفية أو عاد للغرفة)
    multiStartBtn?.classList.toggle("hidden", !amHost || count < 2);
    // العدد المختار حدّ أقصى لا شرط (قرار المستخدم — الخطوة 1.4): المضيف يبدأ بالموجودين،
    // لكن الزر يقول صراحةً إنه يبدأ بعدد ناقص حتى لا يترك صديقاً على وشك الانضمام بلا قصد
    const full = count >= max;
    if (multiStartBtn && amHost && count >= 2) multiStartBtn.textContent = startButtonLabel(count, max);
    if (amHost) {
      if (multiWaitHint) multiWaitHint.textContent = count < 2
        ? "بانتظار انضمام لاعب آخر على الأقل..."
        : full
        ? `✅ اكتمل العدد (${count} من ${max})`
        : `${count} من ${max} لاعبين — يمكنك البدء الآن أو انتظار المزيد`;
    } else {
      if (multiWaitHint) multiWaitHint.textContent = full
        ? `✅ اكتمل العدد — بانتظار أن يبدأ المضيف...`
        : `${count} من ${max} لاعبين — بانتظار أن يبدأ المضيف...`;
    }
    // 1.9: انقطعتُ ومقعدي يُستعاد — هذا ما أراه (لا عدّاد لاعبين لست بينهم)
    if (onlineManager.lobbyReconnecting && onlineManager.lobbyReconnecting()) {
      if (multiWaitHint) multiWaitHint.textContent = "📶 انقطع اتصالك — نعيد الاتصال…";
      multiStartBtn?.classList.add("hidden");
    }
  }

  // نص زر البدء: "ابدأ المباراة" عند الاكتمال، وإلا "ابدأ بلاعبَين (من 3)" / "ابدأ بـ3 لاعبين (من 4)"
  function startButtonLabel(count, max) {
    if (count >= max) return "🚀 ابدأ المباراة";
    const who = count === 2 ? "بلاعبَين" : `بـ${count} لاعبين`;
    return `🚀 ابدأ ${who} (من ${max})`;
  }

  // المضيف يبدأ المباراة
  multiStartBtn?.addEventListener("click", async () => {
    if (!_isMultiHost) return;   // حماية إضافية: غير المضيف لا يبدأ حتى لو ظهر الزر لحظةً
    await onlineManager.startMultiGame();
  });

  // بدء المباراة الجماعية (للجميع)
  function startMultiMatch(room) {
    const allPlayers = room.players || {};
    // نستبعد من غادر فعلياً (قد تحمل اللقطة لاعباً خرج للتوّ) — لا يظهر اسمه فوق اللوحة
    const players = {};
    Object.entries(allPlayers).forEach(([uid, p]) => {
      if (p && p.active !== false) players[uid] = p;
    });
    const myNum = onlineManager.playerNum;
    const names = {};
    Object.values(players).forEach(p => { names[p.num] = p.name; });
    config.rows = room.cfg.rows; config.cols = room.cfg.cols;
    // مهم: نطاق أرقام اللاعبين قد لا يبدأ من 1 (بعد مغادرات) —
    // منطق التناوب يعتمد على (رقم % players)+1 فيجب أن يغطي أعلى رقم موجود
    const nums = Object.values(players).map(p => p.num).filter(n => typeof n === 'number');
    config.players = nums.length ? Math.max(...nums) : (room.playerCount || 2);
    config.online = true;
    config.aiMode = "online";
    config.onlinePlayerNum = myNum;
    config.onlinePlayerNames = names;
    config.multiPlayers = players;
    // الدور يبدأ عند أصغر رقم حاضر فعلاً
    state.currentPlayer = nums.length ? Math.min(...nums) : 1;
    // (مراجعة v39.2 L2) أسماء هذه المباراة في شريط النافذة الصغيرة — لا أسماء مباراة سابقة (أو مشاهدة) لحظة التحميل
    onlineMyName.textContent = names[myNum] || "";
    onlineOppName.textContent = Object.keys(names).map(Number).filter(n => n !== myNum).sort((a, b) => a - b).map(n => names[n]).join("، ");
    showStep("playing");
    // نستخدم مسار اللعب الأونلاين المتعدد
    launchOnlineMultiGame(myNum, onlineTurnInd, onGameStart);
  }

  // نسخ كود الغرفة الجماعية
  multiCopyCode?.addEventListener("click", () => {
    const code = multiCodeDisplay.textContent;
    navigator.clipboard?.writeText(code);
    multiCopyCode.textContent = "✓ تم النسخ";
    setTimeout(() => { multiCopyCode.textContent = "📋 نسخ الكود"; }, 1500);
  });

  // مغادرة اللوبي الجماعي
  multiLobbyLeave?.addEventListener("click", async () => {
    await onlineManager.leaveRoom();
    _isMultiHost = false;
    showStep("name");
  });

  onlineBackBtn?.addEventListener("click", () => {
    onlineScreen.classList.add("hidden");
    setupScreen.classList.remove("hidden");
    const aiModeSelect = document.getElementById("ai-mode");
    if (aiModeSelect) aiModeSelect.value = "human";
    document.getElementById("ai-difficulty-section")?.classList.add("hidden");
    document.getElementById("player-count").disabled = false;
  });

  // ═══ ما يفعله اللاعب الآن — لدعوات الأصدقاء (v35.9، الخطوة 1.8) ═══
  // "playing": مباراة جارية (أي نوع) أو تبدأ الآن — لا تُقاطَع
  // "done":    على اللوحة بعد نهايتها، أو خرج من مباراة جماعية جارية، أو يشاهد — يغادر بهدوء
  // "waiting": بحث أو غرفة تنتظر — تُلغى بهدوء لقبول دعوة أو إرسالها
  // "busy":    طلب إنشاء/انضمام جارٍ لم تظهر شاشته بعد — لحظة (القبول ينتظر، والدعوة تبقى ظاهرة)
  // "idle":    لا شيء
  function activity() {
    // 2أ (مراجعة الدفعة L3): مشاهدة تُحمَّل — لحظة (لا "في مباراة" فتُرفض الدعوات تلقائياً، ولا خروج منها قبل أن تكتمل)
    if (_spectateLoading) return "busy";
    const boardEl = document.getElementById("board");
    if (boardEl && !boardEl.classList.contains("hidden")) {
      if (config.spectator) return "done";
      return (state.gameFinished || isOutOfMatch()) ? "done" : "playing";
    }
    const onScreen = !onlineScreen.classList.contains("hidden");
    // مباراة تبدأ (3-2-1 أو تُحمَّل الآن) — قبل فحص الطلب الجاري: الانضمام بالكود يُظهر شاشة "اللعب" قبل أن
    // ينتهي طلبه، وهو داخل مباراة فعلاً (كان "busy" فيبقى حضوره "متصل" حتى اللوحة — مراجعة v35.9)
    if (onScreen && !startCountdownEl?.classList.contains("hidden")) return "playing";
    if (onScreen && !stepPlaying.classList.contains("hidden")) return "playing";
    if (_opBusy > 0) return "busy";
    if (onScreen && (!stepSearching?.classList.contains("hidden") || !stepLobby.classList.contains("hidden")
        || !stepMultiLobby?.classList.contains("hidden"))) return "waiting";
    return onlineManager.roomCode ? "waiting" : "idle";
  }
  // إنهاء الانتظار بهدوء (كأزرار الإلغاء نفسها). يرجع true إن صار اللاعب حراً،
  // و false إن تحوّل الانتظار لمباراة بنفس اللحظة (لا نلغي مباراة بدأت)
  async function cancelWaiting() {
    const a = activity();
    if (a !== "waiting") return a === "idle";
    const shown = el => !onlineScreen.classList.contains("hidden") && !!el && !el.classList.contains("hidden");
    if (shown(stepSearching)) {
      await cancelSearchNow();
    } else if (shown(stepMultiLobby)) {
      await onlineManager.leaveRoom();
      _isMultiHost = false;
      showStep("name");
    } else if (shown(stepLobby)) {
      await onlineManager.leaveRoom();          // غرفة ثنائية بالكود أو دعوة تنتظر (كزر الإلغاء)
      showStep("name");
    } else {
      await onlineManager.leaveRoom({ announce: false });   // غرفة بلا شاشة انتظار ظاهرة: مغادرة صامتة
    }
    return activity() === "idle";
  }

  // ═══ الحضور يتبع المباراة نفسها (v35.9 — ملاحظة فحص 1 لـ1.8) ═══
  // "🔵 في مباراة" ما دام يلعب مباراة جارية فقط — نفس تعريف الدعوات (دعوته تُرفض تلقائياً وقتها).
  // انتهت بأي شكل (والنتيجة ما زالت ظاهرة)، أو خرج من مباراة جماعية ما زالت جارية، أو يشاهد: "🟢 متصل" —
  // متاح للدعوة. (كانت "في مباراة" من دخول شاشة اللعب حتى الخروج منها، ولو انتهت المباراة.)
  // تُراجع كل ثانية ما دامت شاشة اللعب ظاهرة، وتتوقف وحدها بعد مغادرتها. الكتابة عند التغيّر فقط.
  // v36.1 (1.14): كل تغيّر في النشاط يُسجَّل مع ما بُني عليه — سجل تشخيص الحضور (JAZAM_PRESENCE() في الـconsole)
  let _lastSyncNote = "";
  function syncPresence() {
    const a = activity();
    if (a !== _lastSyncNote) {
      _lastSyncNote = a;
      try {
        const board = document.getElementById("board");
        presenceNote("activity", `${a} [board=${board && !board.classList.contains("hidden") ? 1 : 0} fin=${state.gameFinished ? 1 : 0}`
          + ` online=${config.online ? 1 : 0} spec=${config.spectator ? 1 : 0} out=${isOutOfMatch() ? 1 : 0}]`);
      } catch {}
    }
    // 2أ (2.2 و2.3): "يشاهد" للمشاهد ولمن خرج من مباراة جماعية جارية ويتابعها، ومع "في مباراة" أونلاين أو "يشاهد" كودُها
    let p = { state: "online", code: null };
    if (_spectateLoading || (a === "playing" && config.spectator)) p = { state: "watching", code: onlineManager.liveMatchCode() };
    else if (a === "playing" || a === "done") {
      const board = document.getElementById("board");
      // 3-2-1 قبل البدء (اللوحة لم تظهر بعد، ونهاية المباراة السابقة لم تُصفَّر): في مباراة
      p = (a === "playing" && (!board || board.classList.contains("hidden")))
        ? { state: "playing", code: (config.online && !config.spectator) ? onlineManager.liveMatchCode() : null }
        : matchPresence();
    }
    try { setMyPresence(p.state, "نشاط: " + a, p.code); } catch {}
    if (a !== "playing" && a !== "done" && !_spectateLoading) stopPresenceSync();      // غادر شاشة اللعب
  }
  function startPresenceSync() {
    stopPresenceSync();
    _lastSyncNote = "";
    _presenceTimer = setInterval(syncPresence, 1000);
    syncPresence();
  }
  function stopPresenceSync() {
    if (_presenceTimer) { clearInterval(_presenceTimer); _presenceTimer = null; }
  }

  // ═══ 3.6ب (3.9): صفحة واحدة فعّالة للحساب ═══
  // أخذت الجلسةَ صفحةٌ أخرى (أو رفضتُ نقل مباراتي إلى هنا): هذه الصفحة تتوقف — لا حضور ولا مؤقّتات ولا كتابة — ونافذة
  // "حسابك مفتوح في مكان آخر" بزر "العب هنا" (تحديث الصفحة: تأخذها من جديد — وتسأل أولاً إن كانت مباراة جارية هناك)
  onlineManager.onSessionLost((why) => {
    stopPresenceSync();
    try { stopDuoLive(); } catch {}
    try { stopTurnTimer(); } catch {}
    hideOutCard();
    hideResumeCover();
    showDormantOverlay(why);
    return onDormant ? onDormant(why) : null;
  });

  // ═══ 3.6ب (قرار 5 و6 و1.18): عند فتح الصفحة — مباراتي التي تركتها ═══
  // تُستدعى بعد الدخول (main.js). جارية وتُلعب في مكان آخر: "انقلها هنا؟" قبل أخذ الجلسة (قرار 6 — لا تُسحب بلا سؤال)، فوق غطاء
  // لا فوق القائمة. جارية بلا صفحة أخرى (تحديث، أو فتح التطبيق من جديد): الرجوع مباشرة بلا سؤال — قرار 2026-12-16 بعد فحص الخطوة 2
  // (كالألعاب الكبيرة بالأدوار: Hearthstone وChess.com): اللوحة تُبنى مغبّشة تحت "جاري الرجوع" ثم تكمل، والانسحاب من زر الخروج.
  // انتهت وأنا غائب: نتيجتها الحقيقية في السجل. مُسحت: تبقى الخسارة المؤقتة
  let _resumeChecked = false;
  async function checkResume() {
    if (_resumeChecked) return;
    _resumeChecked = true;
    // 2ب (مراجعة L3): "كنت أشاهد" يُستهلك مرة واحدة في كل تحميل — مسار آخر (رجوع لمباراتي، صفحة متوقفة) لا يُبقيه لتحميل لاحق
    const wh = watchHint();
    try { sessionStorage.removeItem(WATCH_KEY); } catch {}
    const watchCode = wh ? wh.c : null;
    let pk = { kind: "none" };
    try { pk = await onlineManager.peekMyMatch(); } catch {}
    // (مراجعة) لا نبقيه حتى تُكتب الجلسة — لا مباراة يُرجع لها. v40.1: إلا إن كنتُ أشاهد — يبقى حتى تعود المشاهدة (أو تتعذّر)
    if (pk.kind !== "running" && !watchCode) hideResumeCover();
    if (_resumeAborted) return abortedResume(pk);
    let moved = false;
    if (pk.kind === "running" && pk.elsewhere) {
      showResumeCover("🎮 مباراتك تُلعب في مكان آخر");
      const move = await askChoice({
        title: "🎮 عندك مباراة جارية في مكان آخر",
        text: `ضد ${oppNames(pk)} — تُلعب الآن في صفحة أو جهاز آخر. انقلها إلى هنا؟ تكمل من هنا وتتوقف الصفحة الأخرى.`,
        yes: "↪️ انقلها هنا", no: "لا — أكمل هناك",
      });
      if (!move) { onlineManager.goDormant("declined"); return; }      // (الغطاء يُرفع مع نافذة التوقف — onSessionLost)
      showResumeCover("↪️ جاري نقل المباراة إلى هنا…");
      moved = true;
    }
    if (!(await onlineManager.takeSession())) { hideResumeCover(); return; }
    // (مراجعة ثانية) "انقلها هنا" ثم "القائمة" وكتابة الجلسة بطيئة: النقل لا يُلغى بعد إرساله — الصفحة الأخرى توقفت، فنعود
    // للمباراة هنا رغم الضغط (وإلا لا أحد يلعبها فتُخسر بالغياب)
    if (_resumeAborted && moved) _resumeAborted = false;
    if (_resumeAborted) return abortedResume(pk);
    if (pk.kind === "running") return resumeMatch(pk);
    if (!watchCode) hideResumeCover();
    await settleOld(pk);
    return resumeWatching(watchCode);
  }
  // 2ب (قرار 10-ج): المشاهد حدّث الصفحة — يرجع يشاهد كما يرجع اللاعب (إن ما زالت جارية؛ وإلا إشعار وتبقى القائمة)
  // v40.1: تحت غطاء "جاري الرجوع للمشاهدة" (من لحظة فتح الصفحة) — يُرفع حين تظهر اللوحة أو القائمة مع إشعار التعذّر
  async function resumeWatching(code) {
    let ok = false;
    try {
      if (!code || _resumeAborted || !isJoinableRoomCode(code) || onlineManager.roomCode || _opBusy > 0 || _spectateLoading) return;
      if (setupScreen.classList.contains("hidden")) return;      // ليس في القائمة (بدأ شيئاً آخر في الأثناء)
      setupScreen.classList.add("hidden");
      onlineScreen.classList.remove("hidden");
      ok = await spectateCode(code, "menu");
    } finally {
      // v40.2 (فحصك 2026-12-25): كاللاعب — اللوحة جاهزة تحته: تُرى مغبّشة لحظة ثم يزول. تعذّر: يزول فوراً عن القائمة والإشعار
      if (ok) { seeThroughCover(); hideResumeCover(COVER_SEE_MS); } else hideResumeCover();
    }
  }
  // ضغط "القائمة" فوق غطاء علق (اتصال بطيء): الصفحة تعمل من القائمة — مباراة جارية تبقى (التحديث يعيدها)، وغيرها يُسوّى كالعادة
  async function abortedResume(pk) {
    if (pk.kind === "running" && pk.elsewhere) return;      // تُلعب في مكان آخر: لا سؤال ولا أخذ — تلك تكمل
    if (!onlineManager.hasSession()) await onlineManager.takeSession();
    if (pk.kind === "running") { showLeaveToast(STILL_RUNNING); return; }
    return settleOld(pk);
  }
  // مباراة تركتها ولم تعد جارية: انتهت (نتيجتها الحقيقية في السجل)، أو مُسحت (تبقى الخسارة المؤقتة)
  async function settleOld(pk) {
    if (pk.kind === "ended") {
      const r = await onlineManager.settleEndedMatch(pk);
      if (r === "x") { showLeaveToast("⚠️ مباراتك السابقة أُلغيت قبل أن تبدأ — لم تُحسب"); return; }
      const txt = r === "w" ? "🏆 فزت" : r === "l" ? "😔 خسرت" : r === "d" ? "🤝 تعادل" : "";
      showLeaveToast(`🏁 انتهت مباراتك ضد ${oppNames(pk)} أثناء غيابك${txt ? " — " + txt : ""}`);
    } else if (pk.kind === "gone") {
      await onlineManager.clearMatchPointer();
      // (مراجعة L3) غرفتها مُسحت قبل أن أعود (بعد ساعة): الخسارة المؤقتة باقية — نقولها
      if (pk.ptr && (pk.ptr.k === "o" || pk.ptr.k === "m")) showLeaveToast("⚠️ مباراتك السابقة أُغلقت قبل أن تعود إليها — بقيت خسارة في سجلّك");
    }
  }
  async function resumeMatch(pk) {
    showResumeCover();                // (قد يكون ظاهراً منذ فتح الصفحة — نصّه يبقى)
    _rejoining = true;
    setupScreen.classList.add("hidden");
    onlineScreen.classList.remove("hidden");
    showStep("playing");
    if (onlineTurnInd) { onlineTurnInd.textContent = "⏳ جاري العودة للمباراة..."; onlineTurnInd.style.color = "#888"; }
    let info;
    try { info = await onlineManager.rejoinMatch(pk.ptr.c, pk.ptr, () => _resumeAborted); }
    catch (e) {
      _rejoining = false;
      hideResumeCover();
      if (!_resumeAborted) backToMenu();          // (أُلغيت بزر "القائمة": أُعيدت القائمة عند الضغط — واللاعب ربما بدأ غيرها)
      const now = await onlineManager.peekMyMatch().catch(() => ({ kind: "none" }));
      if (now.kind === "ended" || now.kind === "gone") await settleOld(now);
      else showLeaveToast(_resumeAborted ? STILL_RUNNING : (e.message || "تعذّرت العودة للمباراة"));
      return;
    }
    _rejoining = false;
    onlineManager.startMatchLive();   // النبض فوراً: عودتي تُكتب ومهلتي تتوقف قبل أن تُبنى اللوحة
    const room = info.room, me = info.seat;
    const names = room.multi ? Object.fromEntries(Object.values(room.players || {}).filter(p => p && typeof p.num === "number").map(p => [p.num, p.name]))
                             : { 1: room.p1name, 2: room.p2name };
    onlineMyName.textContent = names[me] || "";
    onlineOppName.textContent = room.multi ? "" : (names[me === 1 ? 2 : 1] || "");
    try { await launchOnlineResume(info, onlineTurnInd, onGameStart); }
    catch (e) { console.error("resume", e); showLeaveToast("⚠️ تعذّر بناء المباراة — حدّث الصفحة"); }   // (مراجعة) لا غطاء عالق
    // اللوحة جاهزة تحت الغطاء: تُرى مغبّشة لحظة ثم يزول الغطاء وحده (المباراة جارية — النبض بدأ أعلاه، فلا غياب يُحسب)
    seeThroughCover();
    hideResumeCover(COVER_SEE_MS);
  }
  function backToMenu() {
    onlineScreen.classList.add("hidden");
    setupScreen.classList.remove("hidden");
    showStep("name");
  }
  // زر "القائمة" فوق غطاء علق وقراءة المباراة تنتظر: القائمة فوراً (لا شاشة لعب فارغة). بعد بناء حالة المباراة لا شيء
  // (اللوحة تُبنى — الغطاء رُفع فقط)
  let _rejoining = false;
  _coverAbortHook = () => { if (_rejoining) backToMenu(); };

  // 2أ (2.3): مشاهدة مباراة صديق من قائمة الأصدقاء — جارية فقط. يرمي الخطأ لمن استدعاه (main.js يعيد اللاعب ويقوله)
  async function watchMatch(code) {
    if (_opBusy > 0) throw new Error("⏳ انتظر لحظة ثم أعد المحاولة");
    // شبكة أمان (مراجعة الدفعة H2): لاعب في غرفة لا يتحوّل مشاهداً لغيرها (يترك مقعده فيخسر بالغياب)
    if (onlineManager.roomCode && !onlineManager.isSpectator) throw new Error("أنت في غرفة أو مباراة الآن");
    _spectateLoading = true;
    try {
      prepSpectatePanel();
      showStep("playing");
      await launchSpectator(code, onlineTurnInd, onGameStart, { liveOnly: true });
    } catch (e) {
      _spectateLoading = false;
      unprepSpectatePanel();
      showStep("name");
      syncPresence();    // لا يبقى "يشاهد" لحظة عند أصدقائي بعد الفشل
      throw e;
    } finally { _spectateLoading = false; }
  }

  return { showStep, activity, cancelWaiting, startPresenceSync, stopPresenceSync, checkResume, watchMatch };
}

const STILL_RUNNING = "⏳ مباراتك ما زالت جارية ومهلة غيابك تجري — حدّث الصفحة للرجوع لها";
// اسم الخصم (أو الخصوم) من لقطة مباراتي
function oppNames(pk) {
  const room = (pk && pk.room) || {}, me = pk && pk.seat;
  if (room.multi) {
    const n = Object.values(room.players || {}).filter(p => p && typeof p.num === "number" && p.num !== me).map(p => p.name || "لاعب");
    return n.join(" و") || "خصومك";
  }
  return (me === 1 ? room.p2name : room.p1name) || "خصمك";
}

// ═══ 3.6ب (قرار 2026-12-16): غطاء الرجوع لمباراة جارية ═══
// يظهر بدل القائمة لحظة فتح الصفحة (تلميح "كنتُ في مباراة" على هذا الجهاز)، أو حين تبدأ العودة. معتم حتى تُبنى اللوحة تحته،
// ثم شفاف مغبّش (اللوحة تُرى "واقفة") لحظةً، ثم يزول وحده. تحت نوافذ الأسئلة والصفحة المتوقفة، ويحجب النقر ما دام ظاهراً.
// (مراجعة) لا يعلق: اتصال بطيء أو مقطوع (القراءة تنتظر عودته) — بعد 8 ثوانٍ معتماً بلا سؤال ظاهر: "الاتصال بطيء" وزر "القائمة"
// (يرفعه ويُلغي العودة: المباراة تبقى جارية، والتحديث يعيدها)
const COVER_SEE_MS = 900, COVER_STALL_MS = 8000;
let _coverEl = null, _coverText = null, _coverBtn = null, _coverTimer = null, _coverStall = null;
let _resumeAborted = false, _coverAbortHook = null;
export function showResumeCover(text) {
  if (_coverTimer) { clearTimeout(_coverTimer); _coverTimer = null; }
  if (!_coverEl) {
    const wrap = document.createElement("div");
    wrap.id = "resume-cover";
    wrap.className = "jz-cover";
    const t = document.createElement("p"); t.className = "jz-cover-text";
    wrap.appendChild(t); document.body.appendChild(wrap);
    _coverEl = wrap; _coverText = t;
    text = text || "↩️ جاري الرجوع للمباراة…";
  }
  _coverEl.classList.remove("jz-cover-see");
  setCovering(true);
  if (text) {
    _coverText.textContent = text;
    if (_coverBtn) { try { _coverBtn.remove(); } catch {} _coverBtn = null; }   // مرحلة جديدة (السؤال أو النقل): المهلة من جديد
  }
  armCoverStall();
}
function armCoverStall() {
  if (_coverStall) clearTimeout(_coverStall);
  const el = _coverEl;
  _coverStall = setTimeout(() => {
    _coverStall = null;
    if (_coverEl !== el || el.classList.contains("jz-cover-see") || _coverBtn) return;
    if (_choice) { armCoverStall(); return; }           // سؤال ظاهر فوقه: ننتظر اللاعب لا الشبكة
    _coverText.textContent = "📶 الاتصال بطيء — نحاول الرجوع للمباراة…";
    const b = document.createElement("button");
    b.className = "jz-btn-secondary jz-cover-btn"; b.textContent = "القائمة";
    b.addEventListener("click", () => {
      _resumeAborted = true;
      hideResumeCover();
      try { if (_coverAbortHook) _coverAbortHook(); } catch {}
    });
    el.appendChild(b); _coverBtn = b;
  }, COVER_STALL_MS);
}
function seeThroughCover() {
  if (_coverStall) { clearTimeout(_coverStall); _coverStall = null; }
  if (_coverEl) { _coverEl.classList.add("jz-cover-see"); setCovering(false); }
}
// v40.2 (فحصك 2026-12-25: "خلف الغباش صفحة الدخول او الصفحة الرئيسية"): الغطاء المعتم شفاف قليلاً (6%) وبغباش — ما تحته
// يُرى ظلالاً. ما دام معتماً تبقى شاشتا الدخول والقائمة مخفيتين (css: html.jz-covering) فلا يُرى خلفه إلا الخلفية، ثم اللوحة في مرحلة الغباش
function setCovering(on) { try { document.documentElement.classList.toggle("jz-covering", !!on); } catch {} }
export function hideResumeCover(afterMs = 0) {
  const el = _coverEl;
  if (!el) return;
  if (_coverStall) { clearTimeout(_coverStall); _coverStall = null; }
  if (_coverTimer) clearTimeout(_coverTimer);
  _coverTimer = setTimeout(() => {
    _coverTimer = null;
    if (_coverEl !== el) return;
    _coverEl = null; _coverText = null; _coverBtn = null;
    setCovering(false);
    el.classList.add("jz-cover-out");
    setTimeout(() => { try { el.remove(); } catch {} }, 320);
  }, afterMs);
}
// main.js: لحظة تحميل الصفحة — تلميح مباراة على هذا الجهاز = الغطاء فوراً (لا قائمة ولا شاشة دخول قبل الرجوع). وتُرفع علامة
// <head> (js/bootHint.js) التي أخفت شاشتي الدخول والقائمة قبل أول رسم: الغطاء فوقهما الآن، أو لا تلميح
export function bootResumeCover() {
  if (matchHint()) showResumeCover();
  else if (watchHint()) showResumeCover(WATCH_COVER_TEXT);      // v40.1: كنتُ أشاهد في هذا التبويب
  try { document.documentElement.classList.remove("jz-resuming"); } catch {}
}
// main.js بعد معرفة الحساب: التلميح لحساب آخر (أو لا حساب) = يُرفع الغطاء. وإلا يبقى حتى يقرّر checkResume
export function coverForUser(uid) {
  const h = matchHint();
  if (!uid || ((!h || h.u !== uid) && !watchHint())) hideResumeCover();
}
// للفحص (المحاكي والمتصفح)
export function resumeCoverState() {
  return _coverEl ? { text: _coverText.textContent, see: _coverEl.classList.contains("jz-cover-see"), stalled: !!_coverBtn } : null;
}
export function pressCoverMenu() { if (!_coverEl || !_coverBtn) return false; _coverBtn.click(); return true; }

// نافذة سؤال بخيارين (بلا إغلاق خارجي): وعد بـ true للأول و false للثاني
let _choice = null;          // { el, resolve, text } — السؤال الظاهر
function askChoice({ title, text, yes, no }) {
  closeChoice(null);
  return new Promise(resolve => {
    const wrap = document.createElement("div");
    wrap.id = "jz-choice";
    wrap.className = "jz-modal";
    const box = document.createElement("div");
    box.className = "jz-modal-box";
    const h = document.createElement("p"); h.className = "jz-modal-title"; h.textContent = title;
    const p = document.createElement("p"); p.className = "jz-modal-text"; p.textContent = text;
    const row = document.createElement("div"); row.className = "jz-modal-row";
    const mk = (label, cls, val) => {
      const b = document.createElement("button"); b.className = cls; b.textContent = label;
      b.addEventListener("click", () => closeChoice(val));
      return b;
    };
    row.append(mk(yes, "jz-btn-primary", true), mk(no, "jz-btn-secondary", false));
    box.append(h, p, row); wrap.appendChild(box); document.body.appendChild(wrap);
    _choice = { el: wrap, resolve, text: `${title} — ${text} [${yes} | ${no}]` };
  });
}
// يغلق السؤال الظاهر بجوابه (null: سؤال أُلغي — صفحة توقفت)
function closeChoice(val) {
  const c = _choice; _choice = null;
  if (!c) return;
  try { c.el.remove(); } catch {}
  if (val !== null) c.resolve(val);
}

// الصفحة المتوقفة (3.9): فوق كل شيء، وزرّها يحدّث الصفحة
let _dormantEl = null;
function showDormantOverlay(why) {
  closeChoice(null);
  if (_dormantEl) return;
  const wrap = document.createElement("div");
  wrap.id = "session-lost";
  wrap.className = "jz-modal jz-modal-top";
  const box = document.createElement("div");
  box.className = "jz-modal-box";
  const h = document.createElement("p"); h.className = "jz-modal-title";
  h.textContent = why === "declined" ? "📱 مباراتك تكمل في المكان الآخر" : "📱 حسابك مفتوح في مكان آخر";
  const p = document.createElement("p"); p.className = "jz-modal-text";
  p.textContent = why === "declined"
    ? "توقفت هذه الصفحة كي لا تلعب من مكانين. أكمل هناك، أو العب هنا (تُسأل عن نقل المباراة)."
    : "فتحتَ اللعبة في صفحة أو جهاز آخر، فتوقفت هذه الصفحة. اللعب يكمل هناك.";
  const row = document.createElement("div"); row.className = "jz-modal-row";
  const b = document.createElement("button"); b.className = "jz-btn-primary"; b.textContent = "▶️ العب هنا";
  b.addEventListener("click", () => location.reload());
  row.appendChild(b);
  box.append(h, p, row); wrap.appendChild(box); document.body.appendChild(wrap);
  _dormantEl = wrap;
}
// للفحص (المحاكي والمتصفح): النافذتان كما تظهران، وجواب السؤال الظاهر
export function sessionOverlayState() { return _dormantEl ? _dormantEl.textContent : null; }
export function choiceState() { return _choice ? _choice.text : null; }
export function answerChoice(val) { if (!_choice) return false; closeChoice(!!val); return true; }

export function launchOnlineGame(myPlayerNum, onlineTurnInd, onGameStart) {
  config.aiMode = "online";
  config.online = true;          // ضمان: بعض المسارات لم تكن تضبطها فيسقط تأكيد الانسحاب
  config.spectator = false;
  config.onlinePlayerNum = myPlayerNum;
  config._resuming = false; config._prov = null; config._afterRecord = null;
  onlineManager.getOpponentUid().then(uid => { config.onlineOpponentUid = uid; });

  if (onlineTurnInd) {
    onlineTurnInd.textContent = "⏳ جاري تحميل اللعبة...";
    onlineTurnInd.style.color = "#888";
  }

  // مباراة أُلغيت قبل أن تبدأ (v35.8): ألغى الخصم بحثه بلحظة انضمامنا، أو اختفت غرفته — لا نبني لوحة
  // لمباراة لن تُلعب، ولا ننتظر خريطة عناصر لن تُبثّ. (اختفاء نراه ونحن بلا شبكة قد يكون انقطاعنا نحن
  // مطبّقاً محلياً — لا نحكم به هنا، يحسمه مسار النهاية المعتاد: "انقطع اتصالك")
  const cancelledEarly = () => {
    const lr = onlineManager.lastRoom();
    return duoCancelledBeforeStart(lr) && (!!lr.abortedBy || onlineManager.isOnline() !== false);
  };

  // الضيف ينتظر خريطة العناصر من المضيف (تزامن التوزيع)
  const prepare = async () => {
    config._sharedElementMap = null; config._mapMissing = false;
    if (myPlayerNum === 2) {
      // نحاول جلب الخريطة (مع إعادة محاولة قصيرة لو المضيف لسا ما بثّها)
      for (let i = 0; i < 10; i++) {
        if (cancelledEarly()) break;
        const map = await onlineManager.fetchElementMap();
        if (map && Object.keys(map).length) { config._sharedElementMap = map; break; }
        await new Promise(r => setTimeout(r, 300));
      }
      noMapFallback();
    }
  };

  setTimeout(async () => {
    await prepare();
    if (cancelledEarly()) {
      state.gameFinished = true;          // زر الخروج بعدها هادئ (لا "انسحاب" من مباراة لم تبدأ)
      showDuoCancelled(onlineManager.lastRoom());
      return;
    }
    // 3.6ب (قرار 5 و1.18): مؤشر مباراتي وخسارتي المؤقتة — صفحة جديدة تعود منه، ومن يغلق صفحته تبقى خسارته
    const lr = onlineManager.lastRoom() || {};
    const oppUid = myPlayerNum === 1 ? lr.p2uid : lr.p1uid;
    startPointer({ oppUid, oppName: (config.onlinePlayerNames || {})[myPlayerNum === 1 ? 2 : 1], count: 2 });
    onGameStart?.();
    wireDuoMatch(onlineTurnInd);
  }, 800);
}

// 3.8أ: خريطة العناصر لم تصل (اتصال مالكها بطيء): لوحتي بلا عناصر — كانت تولّد عناصر من عندها، فأستعمل سمكة ليست عند
// خصمي ويبدو خطي الإضافي في غير دوري. والحَكَم عندي لا يحكم على السمك (3.8ب: التوزيع من وقت البدء، فلا انتظار)
function noMapFallback() { config._mapMissing = !config._sharedElementMap; if (config._mapMissing) config._sharedElementMap = {}; }

// 3.6ب: المؤشر والخسارة المؤقتة عند البدء، والتسجيل في نهايتها يكتب في مفتاحها نفسه (gameEnd.js: _prov/_afterRecord)
function startPointer(opts) {
  try { onlineManager.writeMatchStart(opts).catch(() => {}); } catch {}
  bindPointer();
}
function bindPointer() {
  config._stillMine = () => onlineManager.stillMine();   // 3.6ب (مراجعة H1): التسجيل يسأل قبل أن يكتب
  const ptr = onlineManager.matchPtr();
  const code = ptr ? ptr.c : null;
  config._prov = ptr || null;
  config._afterRecord = ptr ? (used) => onlineManager.finishProvisional(used, code) : null;
}
// مباراة لم تُحسب (اختفت غرفتها، أُلغيت قبل بدئها، أو انتهت بلا دليل على من خرج): لا خسارة مؤقتة تبقى
// (بعد التأكد أن الصفحة ما زالت صاحبة الحساب — مراجعة 3.6ب الثانية: صفحة قديمة استيقظت لا تمحو مدخلاً كتبت فيه الفعّالة نتيجتها)
function discardPointer() {
  const code = onlineManager.roomCode;
  try { onlineManager.stillMine().then(ok => (ok ? onlineManager.discardProvisional(code) : null)).catch(() => {}); } catch {}
}

// ما بعد بناء اللوحة في الثنائي: الحركات والنبض والنهايات والاتصال (مشترك بين البدء والعودة من صفحة جديدة)
function wireDuoMatch(onlineTurnInd, resumed = false) {
  updateOnlineTurnIndicator(onlineTurnInd);
  // 3.6أ: النبض والغياب ومهلة العودة، والنهاية من النتيجة الواحدة (لا من أمر انقطاع ينهيها فوراً)
  startDuoLive();

  if (!resumed) _judge = null;
  requestAnimationFrame(() => {
    useJudge(false);
    onlineManager.onMove((lineKey, nextTurn, byPlayer, bankLeft) => {
      // الثنائي: صاحب الحركة هو الخصم (byPlayer قد يكون undefined) — نستنتجه
      const mover = (typeof byPlayer === 'number') ? byPlayer
                  : (config.onlinePlayerNum === 1 ? 2 : 1);
      applyOnlineMove(lineKey, config, nextTurn, mover, bankLeft);
      updateOnlineTurnIndicator(onlineTurnInd);
    });
  });

  bindSpectatorCount();   // 👁️ اللاعبون يرون عدد من يشاهدهم
  // خروج الخصم أثناء مباراة جارية = فوز لي بنافذة النتيجة وتسجيله (v35.6)
  // (إشارة "أنهى اللعبة" تصل قبل leftBy بنصف ثانية من زر الانسحاب — نفس المعنى)
  // القرار من لقطة الغرفة التي حملت "انتهت" نفسها (لا قراءة شبكة لاحقة)
  onlineManager.onOpponentLeft((room) => { if (!state.gameFinished) endDuoByOpponentExit(false, room); });
  onlineManager.onRestart(() => { if (!state.gameFinished) endDuoByOpponentExit(true, onlineManager.lastRoom()); });

  // ── مراقبة الاتصال ──────────────────────────────────────
  let reconnectBanner = null;
  onlineManager.onConnectionChange(connected => {
    if (connected) {
      reconnectBanner?.remove();
      reconnectBanner = null;
      if (onlineTurnInd) updateOnlineTurnIndicator(onlineTurnInd);
    } else {
      if (reconnectBanner || onlineManager.isDormant()) return;
      reconnectBanner = document.createElement("div");
      reconnectBanner.id = "reconnect-banner";
      reconnectBanner.innerHTML = `
        <span class="rc-spinner">⏳</span>
        <span>انقطع الاتصال — جاري إعادة الاتصال...</span>`;
      document.body.appendChild(reconnectBanner);
      if (onlineTurnInd) {
        onlineTurnInd.textContent = "⚡ جاري إعادة الاتصال...";
        onlineTurnInd.style.color = "#fbbf24";
      }
    }
  });
}

// ══ 3.6ب (قرار 5): العودة لمباراة جارية من صفحة جديدة (بعد تحديث، أو من جهاز آخر) ══════════════
// اللوحة تُبنى من لقطة الغرفة (الإعدادات وخريطة العناصر)، ثم يُعاد سجل الحركات بصمت — والأدوات المستعملة والمشتراة منه
// (__pw__) فيعود المخزون كما كان — ثم الساعة كما هي عند الخادم، ثم الحركات الحيّة من حيث توقف السجل
export function launchOnlineResume(info, onlineTurnInd, onGameStart) {
  const room = info.room, me = info.seat;
  resetMyExitState();
  config.aiMode = "online"; config.online = true; config.spectator = false;
  config.onlinePlayerNum = me;
  config.rows = room.cfg.rows; config.cols = room.cfg.cols;
  if (room.multi) {
    const players = {};
    for (const [uid, p] of Object.entries(room.players || {})) if (p && typeof p.num === "number") players[uid] = p;
    const names = {};
    Object.values(players).forEach(p => { names[p.num] = p.name; });
    const nums = Object.values(players).map(p => p.num);
    config.multiPlayers = players;           // (كل من بدأ — ومن خرج منهم يظهر "خرج" كما في المباراة نفسها)
    config.onlinePlayerNames = names;
    config.players = nums.length ? Math.max(...nums) : 2;
  } else {
    config.multiPlayers = null;
    config.players = 2;
    config.onlinePlayerNames = { 1: room.p1name || "اللاعب 1", 2: room.p2name || "اللاعب 2" };
    config.onlineOpponentUid = (me === 1 ? room.p2uid : room.p1uid) || null;
  }
  config._mapMissing = !room.elementMap;      // حدّثتُ قبل أن يبثّها مالكها
  config._sharedElementMap = room.elementMap && typeof room.elementMap === "object" ? room.elementMap : {};
  config._resuming = true;                   // main.js: الساعة قائمة — لا تُهيَّأ من جديد
  bindPointer();
  if (onlineTurnInd) { onlineTurnInd.textContent = "⏳ جاري العودة للمباراة..."; onlineTurnInd.style.color = "#888"; }
  onGameStart?.();
  return (async () => {
    try { await boardReady(); } catch {}
    newJudge(room.multi);
    replayMoves(info.moves || []);
    config._resuming = false;
    try { onlineManager.onClock((clk) => applyClockState(clk)); } catch {}   // الساعة كما عند الخادم (بعد بنوك السجل)
    try { updateScoreboard(config); } catch {}
    if (room.multi) wireMultiMatch(onlineTurnInd, true); else wireDuoMatch(onlineTurnInd, true);
    // الجماعي: خرج خصومي وأنا غائب — النهاية الآن (القائمة لن تتغيّر لتُطلقها)
    if (room.multi) { try { handleMultiPlayerLeft(config.multiPlayers, onlineTurnInd); } catch (e) { console.error("resume end", e); } }
  })().catch(e => console.error("resume", e));
}
// إعادة السجل بصمت: الحركات كما وصلت حيّة (صاحبها والدور التالي وبنكه)، والأدوات في مخزون صاحبها — وبالحَكَم نفسه (3.8أ):
// ما رُفض حيّاً يُرفض هنا، فلوحة العائد كلوحة من لم يخرج
function replayMoves(moves) {
  for (const m of moves) {
    if (!m || typeof m.key !== "string" || typeof m.by !== "number") continue;
    const v = _judge ? _judge.feed(m) : { ok: true, turn: m.nextTurn };
    if (!v.ok) { _judge.drop(m); continue; }
    if (m.key === "__pw__") { replayPower(m.by, m.pw, config); continue; }
    if (!config.multiPlayers) state.currentPlayer = m.by;   // الثنائي: صاحب الحركة هو صاحب الدور لحظتها
    try { applyOnlineMove(m.key, config, v.turn, m.by, m.bank, true); } catch (e) { console.error("replay", e); }
    if (state.gameFinished) break;
  }
}

// ══ 3.8أ: حَكَم السجل (core/replay.js) ══════════════════════════════
// كل قيد في سجل المباراة يمرّ عليه قبل اللوحة: خط في غير الدور (من صفحة معدّلة) لا يُرسم، والدور التالي يُحسب هنا لا مما كتبه
// صاحب الخط. الخادم يعيد الحكم نفسه في آخر المباراة (3.8ج)، ونهاية المباراة عند المخالفة مع 3.8د
let _judge = null, _live = false;
// multi: غرفة جماعية (ولو بقي فيها اثنان). يُبنى مع أول قيد (لوحة مالك الخريطة جاهزة حينها)، أو الآن للعائد والمشاهد
function newJudge(multi) {
  const seats = config.multiPlayers ? Object.values(config.multiPlayers).map(p => p && p.num).filter(n => typeof n === "number") : [1, 2];
  // خريطة العناصر: المشتركة، أو التي ولّدها جهازي وبثّها (مالكها أصغر مقعد). لم تصل المشتركة: لا نحكم على السمك
  const mine = !config.spectator && config.onlinePlayerNum === Math.min(...seats);
  const map = config._mapMissing ? null : config._sharedElementMap || (mine ? { ...getElementMap() } : null);
  _judge = createJudge({
    rows: config.rows, cols: config.cols, seats, multi: !!multi, map,
    // خارجٌ حين كُتب القيد؟ (وقتاهما من القاعدة) — من خرج بعده كان ما زال فيها
    isOut: (seat, m) => {
      const p = Object.values(config.multiPlayers || {}).find(q => q && q.num === seat);
      if (!p || p.active !== false) return false;
      if (_live && m && m.by === config.onlinePlayerNum) return true;   // خطي لحظة رسمته: خروجٌ أعرفه سبقه (ووقته تقدير جهازي حتى يؤكَّد)
      return !(typeof p.outAt === "number" && m && typeof m.t === "number" && p.outAt > m.t);
    },
  });
  return _judge;
}
function useJudge(multi) {
  const feed = (m) => { _live = true; try { return (_judge || newJudge(multi)).feed(m); } finally { _live = false; } };
  onlineManager.setJudge(feed, (m, v) => {
    _judge?.drop(m);
    if (isInnocent(v.why) || m.by === config.onlinePlayerNum) { console.debug("log entry", v.why, m); return; }
    console.warn("log entry rejected:", v.why, m);
    const who = (config.onlinePlayerNames || {})[m.by];
    if (v.why === "turn" && m.key !== "__pw__") showLeaveToast(`⚠️ وصل خط من ${who || "خصمك"} في غير دوره — لم يُرسم`);
  });
  // خطي رُفض نهائياً والمباراة مستمرة (أُخرجتُ وأنا بلا شبكة ثم تابعتُ المشاهدة): الحَكَم من السجل من جديد، وخطي يُمحى —
  // وإلا بدت خطوط الباقين كلها في غير دورها
  onlineManager.onLineLost((mine, log) => {
    if (state.gameFinished) return;
    if (!log.some(m => m.key === mine.key)) undoLine(mine.key);
    newJudge(multi);
    log.forEach(m => {
      const v = _judge.feed(m);
      if (!v.ok) { _judge.drop(m); return; }
      if (v.kind === "line") applyOnlineMove(m.key, config, v.turn, m.by, m.bank, true);   // خطٌّ رُفض عندي بسبب خطي (المرسوم لا يُعاد)
    });
    state.currentPlayer = _judge.turn();
    try { updateScoreboard(config); } catch {}
  });
  onlineManager.onTool((by, pw) => { try { replayPower(by, pw, config); } catch {} });
}

// ═══ إطلاق اللعب الجماعي (3-4 لاعبين) ═══════════════════════
// ══ وضع المشاهدة: عرض المباراة للقراءة فقط ═══════════════════
// 👁️ عرض عدّاد المشاهدين — يظهر عند وجود مشاهد واحد فأكثر
// 2ب (قرارك 2026-12-23): "👁️ 5 · منهم 2 من صحابك" — بنقرة أسماؤهم. يُحسب هنا من قائمة المشاهدين (في الغرفة، يقرؤها من يعرف
// كودها) وقائمة أصدقائي — لا شيء جديد يُكشف، ولا قواعد جديدة
let _friendsMap = null, _friendsFor = null;
function bindSpectatorCount() {
  const el = document.getElementById("spectator-count");
  const list = document.getElementById("spectator-friends");
  if (!el) return;
  const code = onlineManager.roomCode;
  let last = { count: 0, map: {} };
  const paint = () => {
    const { count, map } = last;
    const me = getCurrentUser()?.uid;
    const fr = _friendsFor === code && _friendsMap ? Object.keys(map).filter(u => u !== me && _friendsMap[u]) : [];
    const names = fr.map(u => {
      const f = _friendsMap[u];
      return (f && typeof f.name === "string" && f.name) || (map[u] && typeof map[u].name === "string" && map[u].name) || "صديق";
    });
    if (count > 0) {
      el.textContent = names.length ? `👁️ ${count} · منهم ${names.length} من صحابك` : `👁️ ${count}`;
      el.classList.remove("hidden");
      el.classList.toggle("has-friends", names.length > 0);
      el.title = names.length ? "اضغط لترى أسماءهم" : (count === 1 ? "مشاهد واحد" : `${count} مشاهدين`);
      el.dataset.friends = names.join("، ");
      if (list && !list.classList.contains("hidden")) {
        if (names.length) list.textContent = "👁️ " + names.join("، "); else list.classList.add("hidden");
      }
    } else {
      el.classList.add("hidden"); el.classList.remove("has-friends"); el.dataset.friends = "";
      list?.classList.add("hidden");
    }
  };
  list?.classList.add("hidden");
  if (_friendsFor !== code) {
    _friendsFor = code; _friendsMap = null;
    readMyFriends().then(m => { if (_friendsFor === code) { _friendsMap = m; paint(); } }).catch(() => {});
  }
  if (el.dataset.boundFriends !== "1") {
    el.dataset.boundFriends = "1";
    const toggle = () => {
      const lst = document.getElementById("spectator-friends");
      if (!lst || !el.dataset.friends) return;
      if (lst.classList.contains("hidden")) { lst.textContent = "👁️ " + el.dataset.friends; lst.classList.remove("hidden"); }
      else lst.classList.add("hidden");
    };
    el.addEventListener("click", toggle);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
  }
  onlineManager.onSpectatorsChange((count, map) => { last = { count, map: map || {} }; paint(); });
}

// 🔊 زر كتم سريع (للمشاهد خاصة — قد يتابع في مكان عام)
function bindSpectatorMute(show) {
  const btn = document.getElementById("spectator-mute");
  if (!btn) return;
  btn.classList.toggle("hidden", !show);
  if (btn.dataset.bound === "1") return;
  btn.dataset.bound = "1";
  btn.addEventListener("click", (e) => {
    e.currentTarget.blur();
    const on = audioManager.toggle();
    btn.textContent = on ? "🔊" : "🔇";
    btn.classList.toggle("muted", !on);
  });
}

// 2ب (قرار 10-ج): المباراة التي أشاهدها في هذا التبويب — يرجع لها بعد تحديث الصفحة (تُمحى بالخروج: leaveSpectator)
export const WATCH_KEY = "jazam.watch";
const WATCH_COVER_TEXT = "👁️ جاري الرجوع للمشاهدة…";
// "كنتُ أشاهد" في هذا التبويب ({c: الكود، t: وقت البدء}) — صالح إن لم يكن أقدم من WATCH_RESUME_MAX_MS. الصيغة القديمة (نص) لا تُعاد
function watchHint() {
  try {
    const raw = sessionStorage.getItem(WATCH_KEY), v = raw && raw[0] === "{" ? JSON.parse(raw) : null, age = v && Date.now() - v.t;
    return v && typeof v.c === "string" && typeof v.t === "number" && age >= -60000 && age < WATCH_RESUME_MAX_MS ? v : null;
  } catch { return null; }
}
const WATCH_RESUME_MAX_MS = 3 * 3600_000;   // "كنت أشاهد" أقدم من هذا لا يُعاد (مباراة طويلة جداً أو تبويب منسي)
export async function launchSpectator(code, onlineTurnInd, onGameStart, opts = {}) {
  const info = await onlineManager.joinAsSpectator(code, opts);
  try { sessionStorage.setItem(WATCH_KEY, JSON.stringify({ c: code, t: Date.now() })); } catch {}

  config.aiMode = "online";
  config.online = true;
  config.rows = info.cfg?.rows || 4;
  config.cols = info.cfg?.cols || 4;
  config.onlinePlayerNum = null;         // مشاهد: بلا رقم لاعب فلا يستطيع اللعب
  config.spectator = true;
  config._spectatorEnded = false;

  const players = info.players || {};
  const names = {};
  Object.values(players).forEach(p => { if (p?.num) names[p.num] = p.name; });
  // الثنائي لا يخزّن players — الأسماء في p1name/p2name على مستوى الغرفة
  if (!info.multi) {
    if (info.p1name) names[1] = info.p1name;
    if (info.p2name) names[2] = info.p2name;
  }
  config.onlinePlayerNames = names;
  config.multiPlayers = info.multi ? players : null;
  const nums = Object.values(players).map(p => p?.num).filter(n => typeof n === 'number');
  config.players = nums.length ? Math.max(...nums) : 2;
  state.currentPlayer = nums.length ? Math.min(...nums) : 1;

  if (onlineTurnInd) {
    // نص محايد أثناء التجهيز — الدور الحقيقي يُعرض بعد اكتمال الاستعادة
    onlineTurnInd.textContent = "👁️ وضع المشاهدة";
    onlineTurnInd.style.color = "#60a5fa";
  }
  // v39.2: أسماء هذه المباراة في شريط النافذة الصغيرة (لا أسماء مباراتي السابقة)، ثم يظهر
  { const nm = Object.keys(names).map(Number).sort((a, b) => a - b).map(n => names[n]).filter(Boolean);
    const a = document.getElementById("online-my-name"), b = document.getElementById("online-opp-name");
    if (a) a.textContent = nm[0] || "";
    if (b) b.textContent = nm.slice(1).join("، ");
    const bar = document.getElementById("online-game-bar"); if (bar) bar.style.visibility = ""; }

  // نجلب خريطة العناصر ليطابق توزيع الأدوات ما يراه اللاعبون
  config._sharedElementMap = null; config._mapMissing = false;
  for (let i = 0; i < 12; i++) {
    const map = await onlineManager.fetchElementMap();
    if (map && Object.keys(map).length) { config._sharedElementMap = map; break; }
    await new Promise(r => setTimeout(r, 300));
  }

  // نُخفي كل عناصر شاشة اللعب حتى تكتمل الاستعادة، ونعرض شاشة تحميل موحّدة
  // (وإلا تظهر الأسماء والأدوات أولاً، ثم اللوحة، ثم يُصحَّح الدور — تسلسل مزعج)
  // نستخدم كلاساً على <body> (لا مراجع عناصر) — العناصر قد يُعاد بناؤها فتضيع المراجع
  const SPEC_PREP = "spectator-preparing";
  document.body.classList.add(SPEC_PREP);
  let loader = document.getElementById("spectator-loading");
  if (!loader) {
    loader = document.createElement("div");
    loader.id = "spectator-loading";
    loader.className = "spectator-loading";
    loader.innerHTML = '<div class="spec-load-box">👁️ جارٍ تجهيز المباراة...</div>';
    document.body.appendChild(loader);
  }
  loader.classList.remove("hidden");

  onGameStart?.();
  bindSpectatorCount();
  bindSpectatorMute(true);   // المشاهد يحتاج كتماً سريعاً

  // استقبال الحركات وعرضها (نفس مسار اللاعبين — لكن بلا قدرة على اللعب)
  requestAnimationFrame(async () => {
    // ننتظر اكتمال تهيئة اللوحة فعلياً (وإلا تضيع أول حركة لأن عناصر الخطوط لم تُبنَ بعد)
    await new Promise(r => setTimeout(r, 350));
    // حماية مطلقة: مهما حدث، نُظهر الشاشة خلال ثانيتين كحدّ أقصى
    setTimeout(() => {
      document.body.classList.remove(SPEC_PREP);
      document.getElementById("spectator-loading")?.classList.add("hidden");
    }, 2000);
    // 1) نعيد بناء ما فات — استعادة حالة صامتة (بلا أنيميشن ولا صوت)
    //    فيجد المشاهد اللوحة جاهزة فوراً بدل مشاهدة إعادة تشغيل للمباراة
    try {
      newJudge(config.multiPlayers);
      const history = await onlineManager.fetchMovesHistory();
      history.forEach(m => {
        const v = _judge.feed(m);           // 3.8أ: ما لم يُرسم عند اللاعبين لا يُرسم عند المشاهد
        if (!v.ok) { _judge.drop(m); return; }
        if (m.key === "__pw__") { replayPower(m.by, m.pw, config); return; }
        applyOnlineMove(m.key, config, v.turn, m.by, m.bank, true);
      });
    } catch {}
    // اكتملت الاستعادة (اللوحة + الدور الصحيح) → نُظهر كل شيء دفعة واحدة
    try { updateOnlineTurnIndicator(onlineTurnInd); } catch {}
    // ننتظر المحرّك نفسه يرسم إطارين فعليين (أدق من مهل التخمين)
    try { await waitForRender(); } catch { await new Promise(r => setTimeout(r, 250)); }
    document.body.classList.remove(SPEC_PREP);
    // نزيل الإخفاء المباشر الذي ورثته نسخة اللوحة الجديدة
    const bEl = document.getElementById("board");
    if (bEl) bEl.style.visibility = "";
    document.getElementById("spectator-loading")?.classList.add("hidden");
    // 2) ثم نتابع الحركات الحيّة (السجل يُسلَّم من أوله: ما أعدنا بناءه يعرفه الحَكَم فلا يُعاد)
    useJudge(config.multiPlayers);
    onlineManager.onMove((lineKey, nextTurn, byPlayer, bankLeft) => {
      const mover = (typeof byPlayer === 'number') ? byPlayer
                  : (state.currentPlayer || 1);
      applyOnlineMove(lineKey, config, nextTurn, mover, bankLeft);
      updateOnlineTurnIndicator(onlineTurnInd);
    });
    onlineManager.onClock((clk) => applyClockState(clk));

    // خروج نظيف: انتهت المباراة أو غادر اللاعبون → رسالة وعودة للقائمة
    // v39.1 (فحصك 2026-12-22): resultWindow = نهاية طبيعية — نافذة النتيجة (من فاز) ظهرت مع آخر حركة وزرّها يُخرج المشاهد؛
    // التنبيه فوقها كان نافذة ثانية. التنظيف (المغادرة، "متصل"، كشف الأدوات) كما هو، والتنبيه فقط إن لم تظهر النتيجة
    const endSpectating = async (msg, opts = {}) => {
      if (config._spectatorEnded) return;
      config._spectatorEnded = true;
      document.body.classList.remove("spectator-preparing");
      document.getElementById("spectator-loading")?.classList.add("hidden");
      try { await onlineManager.leaveSpectator(); } catch {}
      // 2أ (مراجعة التصميم M8): اللوحة تبقى ظاهرة تحت التنبيه، فالمباراة "انتهت" هنا — وإلا صار حضوره "🔵 في مباراة"
      // (ليس مشاهداً ولا انتهت) فتُرفض الدعوات إليه
      state.gameFinished = true;
      try { refreshInventory(config); } catch {}   // قرار 2: انتهت — أدوات اللاعبين تُكشف (ما زال مشاهداً لحظتها)
      config.spectator = false;
      config.online = false;
      config.multiPlayers = null;
      try { setMyPresence("online", "انتهت المشاهدة"); } catch {}   // فوراً (لا ننتظر نبضة المزامنة): الكود يُمحى عند أصدقائي
      if (opts.resultWindow) {
        // زرّها يُخرج المشاهد — يُكتب قبل ظهورها (لا ومضة للنص القديم — مراجعة v39.1 V4؛ endGame التالي يعيد نصّه)
        const btn = document.getElementById("play-again");
        if (btn) btn.textContent = "🏠 العودة للقائمة";
        if (await resultWindowShown()) return;
        // لم تظهر: التنبيه فقط إن بقي على لوحتها — خرج أو قبل دعوة أثناء الانتظار: لا تنبيه فوق شاشة أخرى (مراجعة v39.1 V2)
        const vis = (id) => { const e = document.getElementById(id); return !!e && !e.classList.contains("hidden"); };
        if (!vis("board") || vis("setup-screen") || vis("online-screen") || config.online || config.spectator) return;
      }
      showAlert("#60a5fa", msg, "🏠 العودة للقائمة");
    };
    const watchedCode = onlineManager.roomCode;
    const watching = () => config.spectator && !config._spectatorEnded && onlineManager.roomCode === watchedCode;
    // الثنائي: مغادرة أحد اللاعبين تُعلَن عبر status=finished (بلا هوية)
    // فنستنتج المغادر بالاسم من لقطة الغرفة (من بقي مقابل من كان)
    onlineManager.onOpponentLeft(async () => {
      if (state.gameFinished) { endSpectating("👁️ انتهت المباراة", { resultWindow: true }); return; }   // اكتملت لوحته: endGame استُدعي
      let who = "", winner = "", dropped = false, timedOut = false;
      try {
        const room = await onlineManager.getRoomSnapshot();
        const names = config.onlinePlayerNames || {};
        // 3.6أ: من النتيجة الواحدة (الخاسر وسببها) — وقبلها: leftBy (انسحب بالزر) أو droppedN (انقطع — v35.6)
        const res = room && room.result && typeof room.result === 'object' ? room.result : null;
        // v42.1 (فحصك 2026-12-30): السجل خارج الغرفة، فخبر النهاية قد يسبق آخر خط — كان التنبيه يظهر بلا فائز ويُمنع الخط بعده.
        // ننتظر آخر خط (ومعه نافذة النتيجة)؛ لم يصل: التنبيه بالفائز ونقاطه من النتيجة
        if (res && res.reason === 'natural') {
          const until = Date.now() + LAST_LINE_MS;
          while (!state.gameFinished && watching() && Date.now() < until) await new Promise(r => setTimeout(r, 100));
          if (!watching()) return;   // خرج أو انتقل أثناء الانتظار
          endSpectating(naturalEndText(res.scores, names), { resultWindow: !!state.gameFinished });
          return;
        }
        const outNum = (res && typeof res.loser === 'number') ? res.loser
                     : (room && typeof room.leftBy === 'number') ? room.leftBy
                     : (room && room.dropped1 === true) ? 1
                     : (room && room.dropped2 === true) ? 2 : null;
        if (res && res.reason === 'timeout') timedOut = true;
        if (outNum != null) {
          dropped = res ? (res.reason === 'absence' || res.reason === 'declare') : typeof room.leftBy !== 'number';
          who = names[outNum] || "";
          winner = names[outNum === 1 ? 2 : 1] || "";
        }
      } catch {}
      // نكمل السرد: من غادر ومن فاز (المشاهد يتابع منافسة ومن حقه معرفة نتيجتها)
      const gone = timedOut ? "⏳ نفد وقت" : dropped ? "📡 انقطع" : "🚪 غادر";
      const msg = who
        ? (winner ? `${gone} ${who} — 🏆 فاز ${winner}` : `${gone} ${who} — انتهت المباراة`)
        : "🚪 غادر أحد اللاعبين — انتهت المباراة";
      endSpectating(msg);
    });
    onlineManager.onPlayerLeft((playersOrReason) => {
      if (playersOrReason === "host_left" || playersOrReason === "removed_waiting") {
        // (مراجعة v39.1 V1) الجماعي بعد نهايته الطبيعية: اللاعبون يغادرون نوافذهم فتُمحى الغرفة — نافذة النتيجة ظاهرة عنده، لا تنبيه فوقها
        endSpectating("👁️ انتهت المباراة — غادر اللاعبون", { resultWindow: !!state.gameFinished });
        return;
      }
      const players = playersOrReason || {};
      const nums = Object.values(players).filter(p => p && typeof p.num === 'number');
      // حماية: هذا المنطق يخص الغرف الجماعية فقط.
      // في الثنائي لا توجد قائمة players، فالقائمة الفارغة لا تعني أن أحداً خرج.
      if (!nums.length) return;

      // سرد كامل للمشاهد: من خرج ومن فاز (هو خارج المنافسة، لكنه يعرف ما جرى)
      const prev = config.multiPlayers || {};
      nums.forEach(p => {
        const was = Object.values(prev).find(q => q?.num === p.num);
        if (was && was.active !== false && p.active === false) {
          showLeaveToast(exitToastText(p));   // بسببه: نفد وقته / انقطع / انسحب (v35.7)
        }
      });
      config.multiPlayers = players;
      // نحدّث حالة البطاقات (باهت + شارة "خرج") عند المشاهد أيضاً
      try { updateScoreboard(config); } catch {}

      const active = nums.filter(p => p.active !== false);
      if (active.length === 1 && !state.gameFinished) {
        // بقي لاعب واحد → فاز بخروج البقية
        const w = active[0];
        state.gameFinished = true;
        try { stopTurnTimer(); } catch {}
        endSpectating(`🏆 فاز ${w.name || 'اللاعب'} — خرج بقية اللاعبين`);
      } else if (active.length === 0) {
        // (مراجعة v39.1 V1) الجماعي بعد نهايته الطبيعية: اللاعبون يغادرون نوافذهم فتُمحى الغرفة — نافذة النتيجة ظاهرة عنده، لا تنبيه فوقها
        endSpectating("👁️ انتهت المباراة — غادر اللاعبون", { resultWindow: !!state.gameFinished });
      }
    });
  });
}

export function launchOnlineMultiGame(myPlayerNum, onlineTurnInd, onGameStart) {
  config.spectator = false;   // ضمان: لا تبقى حالة مشاهدة عالقة تمنع اللعب
  resetMyExitState();         // مباراة جديدة: لا خروج سابق ولا بطاقته
  config.online = true;
  config.aiMode = "online";
  config.onlinePlayerNum = myPlayerNum;
  config._resuming = false; config._prov = null; config._afterRecord = null;

  if (onlineTurnInd) {
    onlineTurnInd.textContent = "⏳ جاري تحميل اللعبة...";
    onlineTurnInd.style.color = "#888";
  }

  // كل من ليس "مالك الخريطة" (أصغر رقم حاضر) ينتظرها منه
  const prepare = async () => {
    config._sharedElementMap = null; config._mapMissing = false;
    let owner = 1;
    if (config.multiPlayers) {
      const nums = Object.values(config.multiPlayers)
        .filter(p => p && p.active !== false)
        .map(p => p.num).filter(n => typeof n === 'number');
      if (nums.length) owner = Math.min(...nums);
    }
    if (myPlayerNum !== owner) {
      for (let i = 0; i < 12; i++) {
        const map = await onlineManager.fetchElementMap();
        if (map && Object.keys(map).length) { config._sharedElementMap = map; break; }
        await new Promise(r => setTimeout(r, 300));
      }
      noMapFallback();
    }
  };

  setTimeout(async () => {
    await prepare();
    // 3.6ب (1.18): مؤشر مباراتي وخسارتي المؤقتة (المركز الأخير؛ ومع لاعبَين: خسارة ضد الآخر كالثنائي)
    const mp = Object.entries(config.multiPlayers || {}).filter(([, p]) => p && typeof p.num === "number");
    const other = mp.length === 2 ? mp.find(([, p]) => p.num !== myPlayerNum) : null;
    startPointer({ oppUid: other ? (other[1].uid || other[0]) : null, oppName: other ? other[1].name : "", count: mp.length });
    onGameStart?.();
    wireMultiMatch(onlineTurnInd);
  }, 800);
}

// ما بعد بناء اللوحة في الجماعي (مشترك بين البدء والعودة من صفحة جديدة)
function wireMultiMatch(onlineTurnInd, resumed = false) {
  updateOnlineTurnIndicator(onlineTurnInd);

  if (!resumed) _judge = null;
  requestAnimationFrame(() => {
    useJudge(true);
    // تطبيق حركات أي خصم (متعدد) مع رقم الدور التالي وصاحب الحركة
    onlineManager.onMove((lineKey, nextTurn, byPlayer, bankLeft) => {
      applyOnlineMove(lineKey, config, nextTurn, byPlayer, bankLeft);
      updateOnlineTurnIndicator(onlineTurnInd);
    });
  });

  bindSpectatorCount();   // 👁️ اللاعبون يرون عدد من يشاهدهم
  startDuoLive();         // 3.6أ: النبض والغياب ومهلة العودة (30 ثانية — 3.6ب) — كالثنائي
  // خروج لاعب أثناء اللعب — المباراة تكمّل بالباقين
  onlineManager.onPlayerLeft((playersOrReason) => {
    // الغرفة كلها اختفت أثناء المباراة (لا "انقطع الخصم": المقاعد تُتابَع وحدها) — دفعة الثغرات
    if (playersOrReason === "host_left") { if (!state.gameFinished) { state.gameFinished = true; try { stopTurnTimer(); } catch {} try { onlineManager.stopAgeRenewal(); } catch {} discardPointer(); showRoomGoneAlert(); } return; }
    handleMultiPlayerLeft(playersOrReason, onlineTurnInd);
  });
  onlineManager.onRestart(() => { if (!state.gameFinished) { discardPointer(); showRestartAlert(); } });

  const wiredCode = onlineManager.roomCode;   // 2أ (مراجعة الدفعة H1): هذا المعالج لهذه المباراة وحدها
  onlineManager.onConnectionChange(connected => {
    if (onlineManager.roomCode !== wiredCode) return;   // غادرناها — لا ختم ولا حضور باسمها لغرفة بعدها
    if (onlineTurnInd && connected) updateOnlineTurnIndicator(onlineTurnInd);
    // عدنا للاتصال ضمن مهلة السماح → نمسح ختم الانقطاع لنبقى في المباراة
    // (من خرج من المباراة لا يعنيه ختم: لا نعيد تسليح أمر الانقطاع على مقعد خارج — v35.7)
    // ولا بعد انتهاء المباراة عندي أو أثناء انسحابي: الكتابة على مقعدي تُلغي معاملة انسحاب تنتظر
    // عودة الشبكة (زر الخروج بلا شبكة — مراجعة v35.7 الثانية)
    if (connected && !isOutOfMatch() && !state.gameFinished) onlineManager.clearMyDisconnectMark();
    // (v35.9: بعد نهايتها أو خروجي منها "متصل" — كان يعيد "في مباراة" مع كل عودة اتصال)
    if (onlineManager.isDormant()) return;   // 3.6ب: صفحة متوقفة لا تكتب حضوراً
    const p = matchPresence();
    try { setMyPresence(connected ? p.state : "away", "اتصال المباراة", connected ? p.code : null); } catch {}
  });
}

// معالجة خروج لاعب في المباراة الجماعية
// إشعار عابر (توست) لأحداث المباراة الجماعية
function showLeaveToast(text) {
  const t = document.createElement("div");
  t.textContent = text;
  t.style.cssText = "position:fixed;top:70px;left:50%;transform:translateX(-50%);background:#1e293bee;color:#fff;padding:10px 18px;border-radius:12px;z-index:9999;font-weight:700;font-size:0.95rem;box-shadow:0 4px 20px rgba(0,0,0,.4);direction:rtl";
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

function handleMultiPlayerLeft(players, onlineTurnInd) {
  // المباراة انتهت طبيعياً؟ مغادرة الآخرين بعدها ليست انسحاباً — نتجاهل بصمت
  if (state.gameFinished) {
    // …إلا خروجي أنا وقد وصل مع النهاية في دفعة واحدة (عودة من انقطاع: الحركات أولاً ثم القائمة —
    // مراجعة v35.7): يُسجَّل الآن، قبل أن تحسب النهاية المؤجّلة لحظةً نتيجتي، فلا يُسجَّل لي فوز
    // وأنا خارجها. (بلا بطاقة: نافذة النتيجة النهائية آتية)
    // وأثناء مغادرتي بزر الخروج: يصل صدى الخادم لخروجي قبل تأكيد المعاملة نفسها — فيُسجَّل من هنا،
    // **بصمت** كما في مسار الانسحاب (لا خبرة ولا إنجازات تقفز فوق القائمة — مراجعة v35.7 الثانية)
    const myNow = myPlayerIn(players), myWas = myPlayerIn(config.multiPlayers);
    config.multiPlayers = players;
    if (myNow && myNow.active === false && myWas && myWas.active !== false) {
      if (_leavingMatch && myNow.outReason === "left") {
        // انسحابي أنا: القائمة من الخادم (لحظة خروجي الحقيقية) — مرة واحدة (حارس gameEnd)
        _myExitRecorded = true;
        recordForfeit(config, state.scores).catch(() => {});
      } else {
        recordMyExit(myNow, { silent: _leavingMatch });
      }
    }
    return;
  }

  // 3.6أ: الانقطاع يُتابَع بالنبض والغياب (onlineManager.startMatchLive): من غاب يراه الحاضرون في الشريط ويُخرَج بعد
  // مهلته ("انقطع") بمعاملة تتحقق منها القواعد — كانت هنا مهلة 10 ثوانٍ على ختم disconnectedAt
  // إشعار "اللاعب X خرج" — نكتشف من تحوّل لغير نشط (مقارنة بالحالة السابقة)
  const prev = config.multiPlayers || {};
  const me = config.onlinePlayerNum;
  let myExit = null;   // خرجتُ أنا الآن (نفد وقتي / انقطعت ولم أعد) — يُعالَج بعد تحديث القائمة
  Object.values(players || {}).forEach(p => {
    const was = Object.values(prev).find(q => q.num === p.num);
    if (was && was.active !== false && p.active === false) {
      if (p.num === me) myExit = p;
      // v41.0 (3.4): كل خروج يُعلن من هنا — كما اعتمده الخادم. (نفاد الوقت كان يعلنه عدّاد كل جهاز لحظة يراه، فيعلن خسارة
      // لاعب انقطع للتوّ وله مهلة عودة)
      else showLeaveToast(exitToastText(p));
    }
  });
  // نحدّث حالة اللاعبين النشطين (المنسحب active:false)
  const active = Object.values(players || {}).filter(p => p.active !== false);
  config.multiPlayers = players;
  updateScoreboard(config); // تحديث حالة "خرج" في شريط النقاط فوراً
  // نزامن الأسماء المعروضة مع القائمة الحيّة (لا يبقى اسم لاعب غادر فوق اللوحة)
  const liveNames = {};
  Object.values(players || {}).forEach(p => { if (p && p.num) liveNames[p.num] = p.name; });
  if (Object.keys(liveNames).length) config.onlinePlayerNames = liveNames;
  // لو الدور الحالي عند لاعب منسحب → ننقله لأول نشط (حساب متطابق عند الجميع)
  try { skipInactiveTurn(config); } catch {}
  // v35.7: خروجي يُسجَّل لحظة حدوثه — قبل أي نهاية، فالمركز والعملات من هذه اللحظة، ولا تضيع
  // الخسارة لو أُغلقت الصفحة بعدها. (النهاية اللاحقة تعرض النتيجة النهائية بلا تسجيل ثانٍ)
  // (وأنا أغادر بزر الخروج: بصمت وبلا بطاقة — أترك الصفحة إلى القائمة)
  const myRecord = myExit ? recordMyExit(myExit, { silent: _leavingMatch }) : null;
  updateOnlineTurnIndicator(onlineTurnInd);
  // النص الظاهر فوق اللوحة: خرجتُ → "👁️ خرجت من المباراة — تشاهد · دور فلان" فوراً (لا حتى الحركة التالية)
  if (myExit) { try { renderTurnText(config); } catch {} }
  // لو بقي لاعب واحد فقط نشط → فوز بانسحاب الخصوم
  // فوز بانسحاب الخصوم: فقط إذا كنتُ أنا اللاعب النشط المتبقّي
  // (الخارج/المنقطع لا يفوز لو خرج خصومه بعده — هو خارج المنافسة أصلاً)
  // v35.6: النهاية تمرّ على نافذة النتيجة نفسها (فوز مسجّل + خبرة + عملات الجواهر)
  // بدل رسالة ثم إعادة تحميل (كانت لا تسجّل شيئاً وتضيّع العملات)
  if (active.length <= 1) {
    const me = config.onlinePlayerNum;
    const iAmActive = Object.values(players || {}).some(p => p.num === me && p.active !== false);
    if (iAmActive) {
      // نراعي العدد ونذكر الاسم والسبب عند خصم واحد (أوضح وأدفأ)
      finishMatchByExit(lastStandingTitle(Object.values(players || {}).filter(p => p && p.num !== me)));
    } else {
      // أنا خارج (نفد وقتي أو انقطعت ثم عدت): المباراة انتهت — نتيجتي سُجّلت لحظة خروجي،
      // والنافذة تعرض الترتيب النهائي
      finishMatchByExit("🏁 انتهت المباراة — كنت خارجها");
    }
  }
  // خرجتُ والمباراة مستمرة للباقين: بطاقة واضحة (مركزي + خياران) بدل توست عابر
  if (myRecord && !state.gameFinished && !_leavingMatch) showOutCard(myRecord);
  // (تخطّي أدوار المنسحب يُدار في منطق الدور)
}

// عنوان آخر الباقين — بسبب خروج خصومه (v41.0: كان "انسحب" ولو نفد وقته أو انقطع)
function lastStandingTitle(others) {
  if (others.length > 1) return others.every(p => p.outReason !== "time" && p.outReason !== "dropped")
    ? "🏆 فزت بالمباراة! انسحب جميع خصومك" : "🏆 فزت بالمباراة! خرج جميع خصومك";
  const p = others[0] || {}, n = p.name || "خصمك";
  return p.outReason === "time"    ? `🏆 فزت بالمباراة! نفد وقت ${n}`
       : p.outReason === "dropped" ? `🏆 فزت بالمباراة! انقطع ${n} ولم يعد`
       :                             `🏆 فزت بالمباراة! انسحب ${n}`;
}

// ── 🏦 الجماعي: نفد بنك المقعد p كما رآه عدّاد هذه الصفحة (main.js) — v41.0 (3.4) ──
// لا شيء يُعلن ولا يُنقل الدور قبل أن يعتمد الخادم خروجه. لاعب انقطع وفي بنكه ثوانٍ: عدّاد كل جهاز يصل الصفر قبل أن يُكتشف
// غيابه (9 ثوانٍ)، فكان الباقون يعلنون خسارته وينقلون دوره ويصفّرون بنكه — والقواعد ترفض إخراجه — فيعود خلال مهلته ليخسر في
// دوره التالي فوراً. وصفحته هو كانت تُخرجه من المباراة بنفسها حين تعود الشبكة.
// nextAfter(): الدور بعده بين النشطين | showTurn(n): الدور n على هذه الشاشة
const _emptyBusy = new Set();
export async function multiBankEmpty(p, { nextAfter, showTurn }) {
  const code = onlineManager.roomCode, me = config.onlinePlayerNum;
  if (!code || config.spectator || _emptyBusy.has(p)) return;
  _emptyBusy.add(p);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // ما زالت المباراة نفسها جارية والمقعد فيها؟
  const live = () => onlineManager.roomCode === code && !state.gameFinished && !onlineManager.isDormant()
    && Object.values(config.multiPlayers || {}).some(q => q && q.num === p && q.active !== false);
  try {
    if (p === me) {
      // أنا: الدور ينتقل على شاشتي فوراً، وزر الخروج هادئ من الآن (v35.7) — والكتابة حين يصل نبضي بعد النفاد (3 ثوانٍ على
      // الأكثر): تخطٍّ + بنكي صفر + الساعة في كتابة واحدة ثم خروجي (القواعد لا تقبل حركة من مقعد خرج — 3.6أ).
      // غادرتُ بزر الخروج أثناءها: فوراً بلا انتظار النبض
      const passTo = () => { const n = nextAfter(); return n && n !== p ? n : null; };
      if (passTo()) showTurn(passTo());
      let settle; const confirmed = new Promise(r => { settle = r; });
      noteMyExitPending("time", confirmed);
      let out = null;
      while (!out && live() && onlineManager.bankState(p) === "expired") {
        if (onlineManager.isOnline() !== false && (_leavingMatch || onlineManager.seatHereAfterEmpty(p))) out = await onlineManager.timeOutSelfMulti(passTo());
        if (!out) await wait(400);
      }
      settle(out);
      // لم أخرج: انقطعتُ قبل النفاد فأوقف الخادم ساعتي، وعدتُ خلال مهلتي — الدور ما زال لي
      if (!out && live() && !_myExitRecorded) {
        _pendingExit = null;
        const t = onlineManager.clockTurn();
        if (t) showTurn(t);
      }
      return;
    }
    // غيري: يُخرج نفسه (أعلاه). لم يفعل خلال 4 ثوانٍ وكان حاضراً لحظة النفاد (صفحة متجمّدة): نُخرجه، ثم ننقل دوره إن اعتُمد خروجه
    await wait(4000);
    while (live() && onlineManager.bankState(p) === "expired") {
      if (onlineManager.isOnline() !== false && onlineManager.seatHereAfterEmpty(p)) {
        const players = await onlineManager.markPlayerInactiveByNum(p);
        if (players) {
          const next = nextAfter();
          if (onlineManager.roomCode === code && !state.gameFinished && onlineManager.clockTurn() === p && next && next !== p) {
            showTurn(next);
            // إبلاغ الجميع بنقل الدور، وبنك النافد صفر وبدء دور التالي — كتابة واحدة (3.8أ: كانتا اثنتين)
            onlineManager.pushTurn({ key: "__skip__", w: p, nextTurn: next, clock: true, bankLeft: 0, bankSeat: p });
          }
          return;
        }
      }
      await wait(1500);
    }
  } finally { _emptyBusy.delete(p); }
}

// ── 🚪 خروجي من مباراة جماعية جارية (v35.7) ──────────────────────
let _pendingExit = null;      // نفد وقتي للتو والخادم لم يؤكّد خروجي بعد (رحلة واحدة)
let _myExitRecorded = false;  // سُجّل خروجي في هذه المباراة (مرة واحدة)
let _leavingMatch = false;    // أغادر بزر الخروج الآن: كل تسجيل بعده صامت (لا نوافذ فوق القائمة)
function resetMyExitState() { _pendingExit = null; _myExitRecorded = false; _leavingMatch = false; hideOutCard(); }

function myPlayerIn(players) {
  const me = config.onlinePlayerNum;
  return Object.values(players || {}).find(p => p && p.num === me) || null;
}

// main.js عند نفاد بنكي: خروجي مؤكّد محلياً قبل أن يؤكّده الخادم — فلا يظهر خلال تلك الرحلة
// تحذير "الانسحاب = خسارة" ولا يتحوّل ضغط الخروج فيها إلى انسحاب (يُسقط عملات نفاد الوقت).
// promise: كتابة خروجي (تُرجع قائمة اللاعبين كما اعتمدها الخادم) — لمركزي لو غادرت قبل وصولها
export function noteMyExitPending(reason, promise = null) {
  if (!_myExitRecorded) _pendingExit = { reason, promise: Promise.resolve(promise).catch(() => null) };
}

// 3.7: نفد وقتي وأنا واقف بلا لعب (60 ثانية فأكثر) — كالمنسحب: جواهر المباراة تضيع
function idleOut(reason) { return reason === "time" && wasIdle(); }

// لقطة من الإعدادات لتسجيل مؤجَّل: المغادرة تصفّرها بعد لحظات
function snapshotConfig() {
  return {
    ...config,
    onlinePlayerNames: { ...(config.onlinePlayerNames || {}) },
    multiPlayers: config.multiPlayers ? JSON.parse(JSON.stringify(config.multiPlayers)) : null,
    colors: [...(config.colors || [])],
  };
}

// ═══ 2أ (2.2 و2.3): حضوري واللوحة ظاهرة — وكود المباراة لأصدقائي ═══
// المشاهد: "👁️ يشاهد" حتى تنتهي المباراة. لاعب خرج من مباراة جماعية ما زالت جارية ويتابعها: "يشاهد" (قرار 10-ب).
// في مباراة أونلاين: "في مباراة" مع كودها — ضد الكمبيوتر أو محلياً أو تحدي اليوم: بلا كود (لا يُشاهَد). انتهت: "متصل".
export function matchPresence() {
  const code = onlineManager.liveMatchCode();   // مراجعة الدفعة (M1): غرفة تنتظر أو لوبي لا يُنشر كودها
  if (config.spectator) return state.gameFinished ? { state: "online", code: null } : { state: "watching", code };
  if (state.gameFinished) return { state: "online", code: null };
  if (isOutOfMatch()) return { state: "watching", code };
  return { state: "playing", code: config.online ? code : null };
}

// هل أنا خارج مباراة ما زالت جارية؟ (نفد وقتي / انقطعت ولم أعد) — زر الخروج بعدها هادئ
export function isOutOfMatch() {
  const mp = config.multiPlayers;
  if (!config.online || config.spectator || !mp || typeof mp !== "object") return false;
  if (_pendingExit || _myExitRecorded) return true;
  const mine = myPlayerIn(mp);
  return !!(mine && mine.active === false);
}

// نصّ إشعار خروج لاعب آخر حسب سببه (الغرف القديمة بلا سبب = انسحب)
function exitToastText(p) {
  const n = (p && p.name) || "لاعب";
  if (p && p.outReason === "time")    return `⏳ نفد وقت ${n} — خرج من المباراة`;
  if (p && p.outReason === "dropped") return `📡 انقطع ${n} ولم يعد — خرج من المباراة`;
  return `🚪 ${n} انسحب من المباراة`;
}

// تسجيل خروجي فوراً (مرة واحدة لكل مباراة — وحارس gameEnd أيضاً) + لا ختم انقطاع بعده.
// المركز من قائمة الخادم التي حملت خروجي: فيها كل خروج سبقه، فلا يتكرّر مركز.
function recordMyExit(p, { silent = false } = {}) {
  _pendingExit = null;
  if (_myExitRecorded) return null;
  _myExitRecorded = true;
  try { onlineManager.disarmMyDisconnectMark(); } catch {}
  const reason = p.outReason || "unknown";
  let rec = null;
  try { rec = recordElimination(config, state.scores, reason, { silent, idle: idleOut(reason) }); }
  catch (e) { console.error("recordElimination", e); }
  return { ...(rec || {}), reason };
}

// خروجي في القائمة التي اعتمدتها معاملة انسحابي: كل خروج فيها سبقه (الخادم رتّبها واحداً بعد الآخر)،
// لكن لحظته عندي تقدير محلي لختم الخادم — نضمن أنه الأحدث فيها فلا يتقدّم عليه بفارق التقدير
// خروجٌ سبقه (وإلا تكرّر مركز). يرجع نسخة.
function asLatestExit(players, myNum) {
  const copy = JSON.parse(JSON.stringify(players || {}));
  const mine = Object.values(copy).find(p => p && p.num === myNum);
  if (mine && mine.active === false) {
    const before = Object.values(copy)
      .filter(p => p && p !== mine && p.active === false && typeof p.outAt === "number")
      .map(p => p.outAt + 1);
    mine.outAt = Math.max(typeof mine.outAt === "number" ? mine.outAt : 0, ...before);
  }
  return copy;
}

let _outCard = null;
function hideOutCard() {
  if (_outCard) { try { _outCard.remove(); } catch {} _outCard = null; }
}
function showOutCard(rec) {
  hideOutCard();
  const reason = rec.reason;
  const title = reason === "time"    ? "⏳ نفد وقتك — خرجت من المباراة"
              : reason === "dropped" ? "📡 انقطع اتصالك ولم تعد خلال المهلة — خرجت من المباراة"
              :                        "🚪 خرجت من المباراة";
  const R = rec.R;
  const box = document.createElement("div");
  box.id = "out-card";
  box.style.cssText = `
    position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:min(92vw,420px);
    background:#1e1e2e;border:2px solid #f87171;border-radius:16px;padding:22px 24px;direction:rtl;
    text-align:center;z-index:9998;box-shadow:0 8px 40px #0008;`;
  const h = document.createElement("p");
  h.style.cssText = "font-size:1.12rem;font-weight:700;margin:0 0 10px;line-height:1.5;";
  h.textContent = title;
  const sub = document.createElement("p");
  sub.style.cssText = "font-size:0.98rem;margin:0 0 6px;color:#cbd5e1;";
  sub.textContent = R && R.myRank ? `سُجّلت نتيجتك: المركز ${R.myRank} من ${R.count}` : "سُجّلت نتيجتك";
  const note = document.createElement("p");
  note.style.cssText = "font-size:0.9rem;margin:0 0 16px;color:#94a3b8;min-height:1em;";
  if (reason === "time" && rec.lost > 0) {
    note.textContent = `💎 ضاعت ${rec.lost} عملة من جواهر هذه المباراة — الوقوف بلا لعب حتى نفاد الوقت يُحسب انسحاباً`;
  }
  if (reason === "dropped") {
    note.textContent = rec.lost > 0
      ? `💎 ضاعت ${rec.lost} عملة من جواهر هذه المباراة — الخروج بالانقطاع بلا عودة يُحسب انسحاباً`
      : "الخروج بالانقطاع بلا عودة يُحسب انسحاباً";
  }
  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:10px;justify-content:center;flex-wrap:wrap;";
  const btn = (text, bg) => {
    const b = document.createElement("button");
    b.textContent = text;
    b.style.cssText = `background:${bg};color:#fff;border:none;padding:10px 18px;border-radius:8px;cursor:pointer;font-size:1rem;`;
    return b;
  };
  const watch = btn("👁️ تابع المشاهدة", "#334155");
  const home  = btn("🏠 العودة للقائمة", "#7c6af7");
  watch.addEventListener("click", hideOutCard);
  // نفس زر الخروج (main.js): بعد خروجي صار هادئاً بلا تحذير ولا تسجيل ثانٍ
  home.addEventListener("click", () => { hideOutCard(); document.getElementById("restart")?.click(); });
  row.append(watch, home);
  box.append(h, sub, note, row);
  _outCard = box;
  document.body.appendChild(box);
  // عملات نفاد الوقت محفوظة: نُظهرها حين يكتمل تثبيتها
  if (reason !== "dropped" && rec.coins && typeof rec.coins.then === "function") {
    rec.coins.then(res => {
      const earned = res && res.earned;
      if (earned > 0 && _outCard === box) {
        note.style.color = "#fcd34d";
        note.textContent = `💎 ربحت ${earned} عملة من هذه المباراة`;
      }
    }).catch(() => {});
  }
}

// ── نهاية المباراة بخروج اللاعبين: نفس نافذة النتيجة والتسجيل (v35.6) ──
// exitInfo: من خرج وكيف ({ رقم: "انسحب" | "انقطع" }) — في الجماعي يُستنتج من active:false
// لقطة فورية للإعدادات والنقاط: لو ضغط اللاعب "خروج" قبل ظهور النافذة تصفّرها main.js،
// فيُسجَّل ما حدث فعلاً، ولا تظهر النافذة فوق القائمة (displayIf).
function finishMatchByExit(title, exitInfo = null, extra = {}) {
  state.gameFinished = true;             // لا حركات ولا أدوار بعدها (ويمنع معالجة ثانية)
  try { onlineManager.stopAgeRenewal(); } catch {}
  try { stopDuoLive(); onlineManager.stopMatchLive(); } catch {}   // 3.6أ: لا نبض ولا أحكام غياب بعد النهاية
  if (config.multiPlayers) { try { onlineManager.markMultiFinished().catch(() => {}); } catch {} }   // 1.16: آخر الباقين
  try { stopTurnTimer(); } catch {}
  hideOutCard();                         // نافذة النتيجة النهائية تحلّ محلّ بطاقة الخروج
  const cfg = snapshotConfig();
  const scores = { ...(state.scores || {}) };
  Promise.resolve(endGame(cfg, scores, true, null, exitInfo, { title, played: playedNow(cfg), ...extra, displayIf: () => config.online === true }))
    .catch(e => console.error("endGame", e));
}

// ── الثنائي: انتهت المباراة بخروج أحد الطرفين (v35.6) ──
// القرار من لقطة الغرفة التي حملت "انتهت" (لا قراءة شبكة لاحقة قد تتأخر أو تتقادم):
// leftBy = انسحب بالزر، droppedN = انقطع (يكتبه onDisconnect مع الحالة ذرّياً).
// مهم: Firebase يطبّق onDisconnect **محلياً** على جهاز من انقطع لحظة يكتشف انقطاعه، فيرى
// "انتهت" أولاً — علامته (dropped<مقعدي>) في نفس اللقطة، و"غير متصل" عندها، يمنعانه من فوز ليس له.
// ولا فوز افتراضي: بلا دليل على خروج الخصم = نهاية بلا تسجيل.
function endDuoByOpponentExit(viaRestart, room) {
  try { onlineManager.stopAgeRenewal(); } catch {}   // دفعة الثغرات (المراجعة L1): انتهت — لا تجديد لعمر غرفتها
  // 3.6أ: انتهت بنتيجة (غياب تجاوز مهلته، نفاد وقت، انسحاب، نهاية طبيعية) — منها وحدها
  if (room && room.result && typeof room.result === "object") { handleDuoResult(room.result); return; }
  if (state.gameFinished) return;
  state.gameFinished = true;             // فوراً: الإشارتان (إنهاء + مغادرة) تصلان معاً
  try { stopTurnTimer(); } catch {}
  try { onlineManager.disarmDuoDisconnect(); } catch {}   // انتهت: لا كتابة بعدها عند إغلاق الصفحة
  const me  = config.onlinePlayerNum;
  const opp = me === 1 ? 2 : 1;
  const r = room || {};
  const iDropped   = r["dropped" + me] === true || onlineManager.isOnline() === false;
  const oppLeft    = r.leftBy === opp || viaRestart;
  const oppDropped = r["dropped" + opp] === true;
  if (iDropped) {
    // أنا من انقطع (أولاً — قبل أي علامة للخصم): المباراة انتهت بخروجي، لا فوز لي.
    // لا نسجّل خسارة: الثنائي بلا مهلة سماح بعد، فقد يكون انقطاعاً عابراً.
    discardPointer();
    showAlert("#f87171", "😔 انقطع اتصالك — انتهت المباراة", "🏠 العودة للقائمة");
    return;
  }
  if (duoCancelledBeforeStart(r)) {
    // أُلغيت قبل أن تبدأ فعلاً (v35.8): ألغى الخصم بحثه بلحظة الانضمام، أو اختفت غرفة المنشئ — لا تُحسب لأحد
    showDuoCancelled(r);
    return;
  }
  if (!oppLeft && !oppDropped) {
    discardPointer();   // 3.6ب: نهاية بلا نتيجة ولا دليل على من خرج — لا تُحسب
    showAlert("#60a5fa", "🏁 انتهت المباراة", "🏠 العودة للقائمة");
    return;
  }
  const name = (config.onlinePlayerNames || {})[opp] || "";
  const title = oppLeft
    ? (name ? `🏆 فزت! انسحب ${name}` : "🏆 فزت! انسحب خصمك")
    : (name ? `🏆 فزت! انقطع اتصال ${name}` : "🏆 فزت! انقطع اتصال خصمك");
  finishMatchByExit(title, { [opp]: oppLeft ? "انسحب" : "انقطع" });
}

// ══ 3.6أ: الحضور في المباراة الثنائية ══════════════════════════
// النبض يبدأ مع اللوحة. غياب الخصم: شريط "انقطع — بانتظار عودته" بعدّاد المهلة الفعلية، وبعد نصفها زر "أعلن النتيجة الآن"
// (قرار 3). النهاية من النتيجة الواحدة التي تكتبها صفحة وتتحقق منها القواعد — يراها الطرفان والمشاهد كما هي.
let _awayTimer = null;
let _awayEls = null;          // نص الشريط وزرّه
let _awaySeen = {};           // الغائبون كما رأيناهم آخر مرة (لتوست "عاد")
function startDuoLive() {
  if (config.spectator || !config.onlinePlayerNum) return;
  onlineManager.startMatchLive();
  _awaySeen = {};
  onlineManager.onAwayChange((info) => { noteReturns(info); renderAwayBanner(); });
  // الثنائي: النهاية من النتيجة. الجماعي: الخروج من قائمة اللاعبين (كما كان)، والنهاية الطبيعية من اللوحة
  onlineManager.onMatchResult(config.multiPlayers ? null : (res) => handleDuoResult(res));
  // المراجعة #11: حركتي الأخيرة رُفضت لنتيجة سبقتها — المباراة تنتهي بها هي (اللوحة اكتملت عندي وحدي)
  onlineManager.onFinalDenied(config.multiPlayers ? null : (res) => { state.gameFinished = false; handleDuoResult(res); });
  if (_awayTimer) clearInterval(_awayTimer);
  _awayTimer = setInterval(() => renderAwayBanner(), 1000);
}
// عاد من كان غائباً (ولم يخرج): توست صغير
function noteReturns(info) {
  const me = config.onlinePlayerNum;
  for (const k of Object.keys(_awaySeen)) {
    if (info[k] || Number(k) === me || state.gameFinished) continue;
    const p = config.multiPlayers ? Object.values(config.multiPlayers).find(q => q && q.num === Number(k)) : null;
    if (p && p.active === false) continue;
    const name = (config.onlinePlayerNames || {})[k] || "";
    if (name) showLeaveToast(`✅ ${name} عاد للمباراة`);
  }
  _awaySeen = { ...info };
}
// من الشريط له: الثنائي الخصم، والجماعي أقرب غائب نشط لانتهاء مهلته
function awayTarget() {
  const me = config.onlinePlayerNum, info = onlineManager.awayInfo();
  if (!config.multiPlayers) { const opp = me === 1 ? 2 : 1; return info[opp] ? { seat: opp, ...info[opp] } : null; }
  const act = Object.values(config.multiPlayers || {}).filter(p => p && p.active !== false && p.num !== me).map(p => p.num);
  const seats = act.filter(n => info[n]).sort((a, b) => info[a].endsAt - info[b].endsAt);
  return seats.length ? { seat: seats[0], ...info[seats[0]] } : null;
}
function stopDuoLive() {
  if (_awayTimer) { clearInterval(_awayTimer); _awayTimer = null; }
  try { onlineManager.onAwayChange(null); onlineManager.onMatchResult(null); } catch {}
  document.getElementById("away-banner")?.remove();
  _awayEls = null;
}
const fmtSec = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function renderAwayBanner() {
  const info = awayTarget();
  let el = document.getElementById("away-banner");
  if (state.gameFinished || !config.online || config.spectator || !info || isOutOfMatch()) { if (el) el.remove(); _awayEls = null; return; }
  const opp = info.seat;
  if (!el || !_awayEls) {
    if (el) el.remove();
    el = document.createElement("div");
    el.id = "away-banner";
    const text = document.createElement("span");
    text.className = "away-text";
    el.appendChild(text);
    document.body.appendChild(el);
    _awayEls = { text };
  }
  const now = onlineManager.serverNow();
  const name = (config.onlinePlayerNames || {})[opp] || (config.multiPlayers ? "لاعب" : "خصمك");
  _awayEls.text.textContent = `⏳ ${name} انقطع — بانتظار عودته ${fmtSec(info.endsAt - now)}`;
}
// النتيجة كما اعتمدها الخادم: الفائز والسبب منها (لا من رؤية أي جهاز لحظتها)
function handleDuoResult(res) {
  if (!res || typeof res !== "object") return;
  stopDuoLive();
  try { onlineManager.stopAgeRenewal(); } catch {}
  if (state.gameFinished) return;
  const me = config.onlinePlayerNum, opp = me === 1 ? 2 : 1;
  const name = (config.onlinePlayerNames || {})[opp] || "";
  const loser = Number(res.loser);
  if (res.reason === "natural") return;      // اللوحة تنتهي بالحركة الأخيرة نفسها (وصلت في الكتابة ذاتها)
  if (res.reason === "timeout") {
    state.gameFinished = true;
    try { stopTurnTimer(); } catch {}
    showLeaveToast(loser === me ? "⏳ نفد وقتك — خسرت المباراة!" : `⏳ نفد وقت ${name || "خصمك"} — فزت!`);
    const cfg = snapshotConfig(), scores = { ...(state.scores || {}) };
    // 3.7: اللقطة الآن (النافذة بعد 800ms — ومن يخرج خلالها يصفّر اللوحة)
    const played = playedNow(cfg), loseCoins = loser === me && wasIdle() ? "idle" : null;
    setTimeout(() => { Promise.resolve(endGame(cfg, scores, true, loser, null, { played, loseCoins, displayIf: () => config.online === true })).catch(e => console.error("endGame", e)); }, 800);
    return;
  }
  if (res.reason === "resign") {
    if (loser === opp) finishMatchByExit(name ? `🏆 فزت! انسحب ${name}` : "🏆 فزت! انسحب خصمك", { [opp]: "انسحب" });
    return;                                  // انسحابي أنا: مسار زر الخروج يسجّله
  }
  if (res.reason === "absence" || res.reason === "declare") {
    if (loser === opp) finishMatchByExit(name ? `🏆 فزت! انقطع اتصال ${name} ولم يعد` : "🏆 فزت! انقطع اتصال خصمك ولم يعد", { [opp]: "انقطع" });
    // (قاعدة 2026-09-26: الانقطاع بلا عودة كالانسحاب — عملات المباراة تضيع. كانت مطبّقة في الجماعي وحده: قطع الشبكة كان أربح من الانسحاب)
    else if (loser === me) finishMatchByExit("😔 انقطع اتصالك ولم تعد خلال المهلة — خسرت المباراة", { [me]: "انقطع" }, { loseCoins: "dropped" });
  }
}

// ── 🚪 مغادرة مباراة أونلاين بزر الخروج (يستدعيها main.js) ──
// أثناء مباراة جارية = انسحاب = خسارة مسجّلة قبل المغادرة. يرجع true إن كان انسحاباً.
export async function leaveOnlineMatch() {
  // نترك الأحداث المعلّقة تُعالَج أولاً (نافذة التأكيد تحجب الصفحة: قد تكون آخر حركة
  // أو خروج الخصم وصلت أثناءها فانتهت المباراة فعلاً)
  await new Promise(r => setTimeout(r, 0));
  hideOutCard();
  stopDuoLive();   // 3.6أ (المراجعة #17): شريط الغياب وعدّاده يتوقفان مع الخروج (كان يبقى ينبض كل ثانية)
  // v35.7: من خرج من مباراة جماعية (نفد وقته/انقطع ولم يعد) سُجّلت نتيجته لحظة خروجه —
  // مغادرته الآن هادئة: لا خسارة ثانية ولا إعادة كتابة سبب خروجه
  const live = !state.gameFinished && !isOutOfMatch();
  // من هنا كل تسجيل صامت: اللاعب يغادر إلى القائمة (لا خبرة ولا إنجازات تقفز فوقها — مراجعة v35.7 الثانية)
  _leavingMatch = true;
  const waitMs = onlineManager.isOnline() === false ? 0 : 4000;   // بلا شبكة لا نعلّق زر الخروج
  // نفد وقتي للتو وأغادر قبل أن يصل تأكيد الخادم: ننتظر خروجي المعتمد (قليلاً) ثم نسجّله بسببه (لا كانسحاب)
  if (_pendingExit && !_myExitRecorded && !state.gameFinished) {
    const { reason, promise } = _pendingExit;
    const cfg = snapshotConfig(), scores = { ...(state.scores || {}) };
    const players = await Promise.race([promise, new Promise(r => setTimeout(() => r(null), waitMs))]);
    if (!_myExitRecorded) {            // (قد يصل التأكيد أثناء الانتظار فيُسجَّل من هناك)
      _pendingExit = null; _myExitRecorded = true;
      if (players) cfg.multiPlayers = asLatestExit(players, cfg.onlinePlayerNum);
      try { recordElimination(cfg, scores, reason, { pending: !players, silent: true, idle: idleOut(reason) }); }
      catch (e) { console.error("recordElimination", e); }
    }
  }
  if (live && config.multiPlayers) {
    // جماعي: نعلّم أنفسنا منسحبين (المباراة تكمل للباقين). مركز المنسحب من ترتيب الخروج كما اعتمده
    // الخادم لا من رؤيتي لحظة الضغط — خروجان متقاربان كانا يأخذان المركز نفسه (مراجعة v35.7).
    // اللقطة الآن (المغادرة تصفّر الإعدادات والنقاط بعد لحظات)، والقائمة من الخادم بعد خروجي.
    // (غالباً يسبق صدى الخادم لخروجي تأكيدَ المعاملة فيُسجَّل من مستمع القائمة — بنفس الطريقة وبصمت)
    state.gameFinished = true;
    const cfg = snapshotConfig(), scores = { ...(state.scores || {}) };
    const res = await onlineManager.leaveRoom({ announce: true });
    const w = res && res.withdraw;
    const mineThere = w && w.players ? myPlayerIn(w.players) : null;
    if (_myExitRecorded) {
      // سجّله مستمع القائمة من صدى الخادم (يسبق تأكيد المعاملة عادةً) — بلحظة خروجي الحقيقية
    } else if (w && w.ok) {
      // اعتُمد انسحابي: مركزي من ترتيب الخروج كما اعتمده الخادم
      cfg.multiPlayers = asLatestExit(w.players, cfg.onlinePlayerNum);
      _myExitRecorded = true;
      recordForfeit(cfg, scores).catch(() => {});
    } else if (mineThere && mineThere.active === false) {
      // كنتُ خارجاً قبل أن يصل انسحابي (أُخرجت بعد مهلة الانقطاع، أو نفد وقتي): النتيجة كما اعتمدها الخادم
      _myExitRecorded = true;
      cfg.multiPlayers = w.players;
      try { recordElimination(cfg, scores, mineThere.outReason || "unknown", { silent: true, idle: idleOut(mineThere.outReason) }); }
      catch (e) { console.error("recordElimination", e); }
    } else {
      // لم يُحسم بعد (بلا شبكة): مركزي من رؤيتي الآن وخروجي "الآن" — ومهمة الانسحاب تكمل وحدها
      _myExitRecorded = true;
      recordForfeit(cfg, scores).catch(() => {});
    }
    return true;
  }
  if (live) {
    // اللقطة تُؤخذ فوراً داخل recordForfeit (قبل أن تصفّر المغادرة النقاط والإعدادات)
    recordForfeit(config, state.scores).catch(() => {});
    state.gameFinished = true;
  }
  if (config.multiPlayers) {
    // جماعي بعد خروجنا منها أو نهايتها: مغادرة هادئة
    await onlineManager.leaveRoom({ announce: false });
  } else {
    // ثنائي أثناء مباراة جارية: إشارة إنهاء ثم مغادرة معلنة (leftBy) — الخصم يرى فوزه.
    // بعد نهايتها: مغادرة صامتة (لا إشارة ولا leftBy فوق غرفة انتهت)
    if (live) {
      await onlineManager.sendRestart();
      await new Promise(r => setTimeout(r, 500));
    }
    await onlineManager.leaveRoom({ announce: live });
  }
  return live;
}

export function updateOnlineTurnIndicator(el) {
  if (state.gameFinished) hideOutCard();   // انتهت: نافذة النتيجة تحلّ محلّ بطاقة الخروج
  if (!el) return;
  if (isOutOfMatch()) {                     // خرجتُ وأتابع الباقين (لا "دور خصمك" بلا معنى)
    el.textContent = "👁️ تشاهد — خرجت من المباراة";
    el.style.color = "#94a3b8";
    return;
  }
  if (config.spectator) {                   // v39.2: المشاهد لا "دور" له ولا "خصم" — دور من؟
    const who = config.onlinePlayerNames?.[state.currentPlayer];
    el.textContent = `👁️ دور ${who || `اللاعب ${state.currentPlayer || 1}`}`;
    el.style.color = "#60a5fa";
    return;
  }
  const isMyTurn = state.currentPlayer === config.onlinePlayerNum;
  el.textContent = isMyTurn ? "🟢 دورك!" : "⏳ دور خصمك...";
  el.style.color = isMyTurn ? "#4ade80" : "#f87171";
}

// v39.1: نافذة النتيجة ظاهرة (أو تظهر خلال 4 ثوانٍ — endGame ينتظر الشبكة قبل عرضها)؟
const LAST_LINE_MS = 4000;   // كم ينتظر المشاهد آخر خط بعد خبر النهاية
// نهاية طبيعية لم يصل آخر خطها: من فاز ونقاطهما
function naturalEndText(scores, names) {
  const a = Number(scores && scores[1]), b = Number(scores && scores[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "👁️ انتهت المباراة";
  if (a === b) return `🤝 تعادل (${a} – ${b})`;
  return `🏆 فاز ${(names && names[a > b ? 1 : 2]) || "اللاعب " + (a > b ? 1 : 2)} (${Math.max(a, b)} – ${Math.min(a, b)})`;
}
async function resultWindowShown(ms = 4000) {
  const shown = () => { const w = document.getElementById("winner-screen"); return !!w && !w.classList.contains("hidden"); };
  const until = Date.now() + ms;   // بالوقت لا بعدد النبضات: تبويب في الخلفية يبطّئ المؤقّتات (مراجعة v39.1 V2)
  while (!shown() && Date.now() < until) await new Promise(r => setTimeout(r, 100));
  return shown();
}
function showAlert(borderColor, message, btnText) {
  const box = document.createElement("div");
  box.className = "end-alert";   // v39.1: للفحوص (لا تنسيق عليه)
  box.style.cssText = `
    position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);
    background:#1e1e2e;border:2px solid ${borderColor};border-radius:16px;
    padding:28px 36px;text-align:center;z-index:9999;box-shadow:0 8px 40px #0008;`;
  const p = document.createElement("p"); p.style.cssText = "font-size:1.2rem;margin-bottom:16px;"; p.textContent = message;
  const btn = document.createElement("button");
  btn.style.cssText = "background:#7c6af7;color:#fff;border:none;padding:10px 24px;border-radius:8px;cursor:pointer;font-size:1rem;";
  btn.textContent = btnText;
  btn.addEventListener("click", () => location.reload());
  box.append(p, btn); document.body.appendChild(box);
}
// ── الثنائي: مباراة أُلغيت قبل أن تبدأ فعلاً (v35.8 — الخطوة 1.3) ──
// abortedBy: ألغى أحد الطرفين بحثه بلحظة انضمام الآخر (المُلغي لا يُسحب لمباراة، والآخر يُبلَّغ هنا)؛
// vanished: اختفت الغرفة (أُغلقت صفحة المنشئ بلحظة انضمامنا فمسحها أمر انقطاعه). لا تُحسب لأحد.
function duoCancelledBeforeStart(room) {
  return !!(room && (room.abortedBy || room.vanished));
}
function showDuoCancelled(room) {
  discardPointer();   // 3.6ب: لم تُحسب — لا خسارة مؤقتة تبقى
  try { onlineManager.disarmDuoDisconnect(); } catch {}
  try { onlineManager.stopAgeRenewal(); } catch {}
  showAlert("#60a5fa", room && room.abortedBy
    ? "⚠️ ألغى الخصم قبل أن تبدأ المباراة — لم تُحسب"
    : room && room.vanished === "midgame"
      ? MIDGAME_GONE                                   // دفعة الثغرات: اختفت غرفة مباراة جارية (لا "قبل أن تبدأ")
      : "⚠️ غادر الخصم قبل أن تبدأ المباراة — لم تُحسب", "🏠 العودة للقائمة");
}
function showDisconnectAlert() { showAlert("#f87171", "❌ انقطع اتصال الخصم!", "🔄 العودة للقائمة"); }
// دفعة الثغرات: غرفة مباراة جارية اختفت (ثنائية أو جماعية) — لا أحد انسحب ولا انقطع؛ لا تُحسب لأحد
const MIDGAME_GONE = "⚠️ انقطعت المباراة — أُغلقت الغرفة قبل نهايتها، ولم تُحسب";
function showRoomGoneAlert() { showAlert("#60a5fa", MIDGAME_GONE, "🏠 العودة للقائمة"); }
// (v35.6: رسائل خروج الخصم في الثنائي صارت نافذة نتيجة — endDuoByOpponentExit)
function showRestartAlert()    { showAlert("#7c6af7", "🔄 الخصم أنهى اللعبة!",  "🏠 العودة للقائمة"); }

// للفحص (المحاكي): شريط "انقطع — بانتظار عودته" كما يظهر الآن
export function awayBannerState() {
  return _awayEls ? { text: _awayEls.text.textContent, declare: !!document.querySelector("#away-banner button") } : null;   // (3.6ب: بلا زر)
}
