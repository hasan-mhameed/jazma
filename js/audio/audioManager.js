// 📄 audioManager.js
// إدارة الأصوات والمؤثرات الصوتية
// Manages game sounds and audio effects

class AudioManager {
  constructor() {
    this.enabled      = true;
    this.volume       = 0.5;
    this.musicEnabled = true;
    this.musicVolume  = 0.3;
    this.audioContext = null;
    this.egyptianMusic = null;
    this._initialized = false;
    this._musicBlocked = null;

    // نهيّئ الصوت بعد أول تفاعل فقط — أحداث يعدّها المتصفح إذناً بالصوت (لا touchstart: Chrome لا يعدّه، فيُنشأ السياق معلّقاً
    // بتحذير — مراجعة 3.6ب 2026-12-18). mousedown/touchend قبل click: السياق جاهز قبل معالج الزر نفسه
    this._armGesture = () => {
      const evs = ["mousedown", "touchend", "click", "keydown"];
      const initOnGesture = () => {
        // حدث لا يعدّه المتصفح إذناً (Escape، أو رفع الإصبع بعد سحب الصفحة): لا ننشئ سياقاً معلّقاً بتحذير — ننتظر اللمسة الحقيقية
        try { if (navigator.userActivation && !navigator.userActivation.isActive) return; } catch {}
        // سياق أُنشئ قبل هذه اللمسة (غير معلّق إلا بلا إذن): يبدأ الآن معها — مهما كان من أنشأه (مراجعة الصوت)
        if (this._initialized) { const c = this.audioContext; if (c && c.state === "suspended") Promise.resolve(c.resume()).catch(() => {}); }
        else this._initAudio();
        evs.forEach(t => document.removeEventListener(t, initOnGesture));
      };
      evs.forEach(t => document.addEventListener(t, initOnGesture));
    };
    this._armGesture();

    // 3.6ب (فحصك 2026-12-18): موسيقى منعها المتصفح قبل أول لمسة (صفحة رجعت لمباراة بلا أي نقرة — التحديث بلا سؤال):
    // تبدأ مع أول لمسة بدل أن تضيع حتى آخر المباراة. play() هنا داخل اللمسة نفسها (لا await ولا مؤقت) — شرط iOS.
    // و"لمسة" لا يعدّها المتصفح إذناً (Escape، رفع الإصبع بعد سحب) لا تستهلك المحاولة (تُعاد عند الرفض).
    // (مراجعة v38.5) touchend وEnter يصلان قبل معالج الزر: زر الخروج يوقفها بعدنا مباشرة فيُلغى التشغيل قبل أن يُسمع (AbortError يُتجاهل)
    const retryMusic = () => this._retryBlockedMusic();
    document.addEventListener("click",   retryMusic);
    document.addEventListener("keydown", retryMusic);
    // (فحصك على آيفون 2026-12-19) Safari على iOS لا يوصل click إلى document من عنصر لا يبدو قابلاً للنقر (اللوحة)، أما أحداث
    // اللمس فتصل دائماً — فكانت الموسيقى تنتظر أول زر عادي بعد خطوات كثيرة. touchend يعدّه المتصفح إذناً، ورفع الإصبع بعد سحب
    // لا يُعدّ فلا يستهلك المحاولة (تُعاد عند الرفض)
    document.addEventListener("touchend", retryMusic);

    // v39.2 (فحصك على الجوال 2026-12-23): أصوات النقر والنتيجة تختفي أحياناً والموسيقى شغّالة — Safari على iOS ينقل سياق
    // المؤثرات إلى "interrupted" (قفل الشاشة، الخلفية، صوت إشعار أو مكالمة من تطبيق آخر)، والموسيقى عنصر <audio> يرجع وحده.
    // مستمع أول لمسة يُزال بعد التهيئة، فلا شيء كان يوقظه: الآن كل لمسة حقيقية توقظ سياقاً غير شغّال (أو تنشئ غيره إن أُغلق)،
    // ورجوع الصفحة للواجهة يحاول إيقاظه بلا لمسة (يسمح به المتصفح بعد تفاعل سابق)
    const keepAlive = () => {
      if (!this._initialized) return;                  // أول لمسة لـ_armGesture
      try { if (navigator.userActivation && !navigator.userActivation.isActive) return; } catch {}
      const c = this.audioContext;
      if (!c) return;
      if (c.state === "closed") { this.audioContext = null; this._initialized = false; this._initAudio(); return; }
      if (c.state !== "running") Promise.resolve(c.resume()).catch(() => {});
    };
    ["mousedown", "touchend", "click", "keydown"].forEach(t => document.addEventListener(t, keepAlive));
    document.addEventListener("visibilitychange", () => {
      if (typeof document === "undefined" || document.visibilityState !== "visible") return;
      const c = this.audioContext;
      if (this._initialized && c && c.state !== "running" && c.state !== "closed") Promise.resolve(c.resume()).catch(() => {});
    });
  }

  _retryBlockedMusic() {
    const m = this._musicBlocked;
    if (!m) return;
    this._musicBlocked = null;
    if (m !== this.egyptianMusic || !this.musicEnabled) return;
    m.play().catch(e => {
      if (e && e.name === "NotAllowedError" && this.egyptianMusic === m && this.musicEnabled && !this._musicBlocked) this._musicBlocked = m;
    });
  }

  // 3.6ب (فحصك 2026-12-18): صفحة ترجع لمباراة جارية بلا أي نقرة (التحديث بلا سؤال) — المتصفح يمنع الصوت حتى أول لمسة، فصوت
  // فوزٍ قبلها يضيع. نجرّب الصوت دون انتظار لمسة: يعمل حيث يسمح المتصفح (التطبيق المثبّت)، وإلا يبقى كما كان (أول لمسة).
  // نسأل المتصفح إن كان يجيب (Firefox: getAutoplayPolicy)، وإلا بملف صمت (sounds/silence.wav — لا صوت فيه أصلاً؛ لا volume = 0:
  // Firefox وSafari يسمحان بالصامت فيكذب الجواب) لا بسياق الصوت مباشرة: سياقٌ يُنشأ بلا إذن يترك تحذيراً في الـconsole،
  // وتشغيلٌ مرفوض مُلتقَط لا يترك شيئاً
  tryUnlock() {
    if (this._initialized || !this.enabled) return;
    let pol = null;
    try { if (typeof navigator !== "undefined" && navigator.getAutoplayPolicy) pol = navigator.getAutoplayPolicy("audiocontext"); } catch {}
    if (pol === "allowed") { this._startUnlocked(true); return; }
    if (pol) return;                                   // disallowed / allowed-muted: أول لمسة كالعادة
    let probe, p;
    try { probe = new Audio("sounds/silence.wav"); p = probe.play(); } catch { return; }
    if (!p || typeof p.then !== "function") return;
    p.then(() => { try { probe.pause(); } catch {} this._startUnlocked(); }).catch(() => {});
  }

  // المتصفح سمح: السياق الآن. وسياقٌ لم يبدأ خلال لحظة يُغلق — لا تتراكم عليه أصوات تنطلق دفعة واحدة عند أول لمسة (ولمسة
  // حقيقية في اللحظة نفسها تبدؤه — initOnGesture). وبعد الإغلاق يعود انتظار أول لمسة
  _startUnlocked(promised = false) {
    if (this._initialized) return;
    this._initAudio();
    const ctx = this.audioContext;
    // المتصفح وعد صراحة (getAutoplayPolicy): يبدأ ولو تأخر جهاز الصوت (Firefox يبلّغ "running" حين يفتحه فقط) — لا يُغلق
    if (!ctx || ctx.state === "running" || promised) { this._retryBlockedMusic(); return; }
    Promise.race([Promise.resolve(ctx.resume()).catch(() => {}), new Promise(r => setTimeout(r, 400))]).then(() => {
      if (this.audioContext !== ctx) return;
      if (ctx.state === "running") { this._retryBlockedMusic(); return; }
      // (لمسة حقيقية في هذه اللحظة بدأته أصلاً — initOnGesture أعلاه — فلا يصل إلى هنا معلّقاً)
      try { Promise.resolve(ctx.close()).catch(() => {}); } catch {}
      this.audioContext = null; this._initialized = false;
      this._armGesture();
    });
  }

  _initAudio() {
    if (this._initialized) return;
    try {
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      // resume بشكل صامت — نتجاهل التحذير
      this.audioContext.resume().catch(() => {});
      this._initialized = true;
    } catch(e) {
      this.enabled = false;
    }
  }

  initAudioContext() {
    this._initAudio();
    return this.audioContext;
  }
  
  // تشغيل صوت باستخدام frequency
  playTone(frequency, duration, type = 'sine', volume = null) {
    if (!this.enabled || !this.audioContext) return;
    const ctx = this.audioContext;

    const play = () => {
      ctx.__jzRan = true;                              // عمل مرة على الأقل (لتمييز "مقاطَع" عن "يبدأ ببطء")
      const oscillator = ctx.createOscillator();
      const gainNode   = ctx.createGain();
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      oscillator.frequency.value = frequency;
      oscillator.type = type;
      const vol = volume !== null ? volume : this.volume;
      gainNode.gain.setValueAtTime(vol, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + duration);
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + duration);
    };

    if (ctx.state === 'running') { play(); return; }
    if (ctx.state === 'closed') return;                // اللمسة التالية تنشئ غيره (keepAlive)
    // v39.2: "suspended" أو "interrupted" (Safari على iOS — كان يُعزف على ساعة متوقفة فلا يُسمع): نوقظه ثم نعزف، ونغمة تأخرت
    // يقظتها (ينتظر لمسة) تُسقط — لا أصوات قديمة دفعة واحدة مع أول لمسة
    // (مراجعة v39.2 L1) لا يُسقط: صوت لمسة الآن (صوت النقرة نفسها ليس "قديماً")، أو سياق لم يعمل بعد قط (Firefox وسماعات
    // بلوتوث تفتح جهاز الصوت ببطء — كان يُعزف متأخراً قبل v39.2). يُسقط فقط ما طُلب بلا لمسة بينما سياق عمل من قبل متوقف
    const t0 = Date.now();
    let inTap = false; try { inTap = !!(navigator.userActivation && navigator.userActivation.isActive); } catch {}
    const ranBefore = !!ctx.__jzRan;
    Promise.resolve(ctx.resume()).then(() => {
      if (this.audioContext === ctx && ctx.state === 'running' && (inTap || !ranBefore || Date.now() - t0 < 400)) play();
    }).catch(() => {});      // (سياق أُغلق قبل أن يبدأ — لا خطأ في الـconsole)
  }
  
  // 🎵 بدء الموسيقى المصرية الخلفية
  startBackgroundMusic() {
    if (!this.musicEnabled) return;
    
    // إيقاف الموسيقى القديمة
    this.stopBackgroundMusic();
    
    // تشغيل الموسيقى المصرية
    this.egyptianMusic = new Audio('sounds/egypt-music.mp3');
    this.egyptianMusic.volume = this.musicVolume;
    this.egyptianMusic.loop = true; // 🔁 تكرار تلقائي!
    
    // تشغيل الموسيقى — منعها المتصفح قبل أول لمسة (لا خطأ): تبدأ مع أول لمسة (3.6ب)
    const m = this.egyptianMusic;
    m.play().catch(err => {
      if (err && err.name === "NotAllowedError") { if (this.egyptianMusic === m) this._musicBlocked = m; return; }
      console.warn('Could not play Egyptian music:', err);
    });
  }
  
  // إيقاف الموسيقى الخلفية
  stopBackgroundMusic() {
    if (this.egyptianMusic) {
      this.egyptianMusic.pause();
      this.egyptianMusic.currentTime = 0;
      this.egyptianMusic = null;
    }
  }
  
  // تفعيل/تعطيل الموسيقى
  toggleMusic() {
    this.musicEnabled = !this.musicEnabled;
    
    if (this.musicEnabled) {
      this.startBackgroundMusic();
    } else {
      this.stopBackgroundMusic();
    }
    
    return this.musicEnabled;
  }
  
  // صوت رسم الخط
  playLineDraw() {
    if (!this.enabled) return;
    
    // نغمة قصيرة وناعمة
    this.playTone(600, 0.1, 'sine');
    
    // نغمة ثانية للتأثير
    setTimeout(() => {
      this.playTone(800, 0.08, 'sine');
    }, 50);
  }
  
  // صوت إكمال مربع
  playSquareComplete() {
    if (!this.enabled) return;
    
    // سلسلة نغمات تصاعدية
    const notes = [523, 659, 784]; // C, E, G
    notes.forEach((freq, index) => {
      setTimeout(() => {
        this.playTone(freq, 0.15, 'triangle');
      }, index * 80);
    });
  }

  // صوت خطأ (رصيد غير كافٍ مثلاً)
  playError() {
    if (!this.enabled) return;
    this.playTone(200, 0.15, 'square');
    setTimeout(() => this.playTone(150, 0.2, 'square'), 100);
  }

  // صوت تيك المؤقّت (آخر ثوان)
  playTick() {
    if (!this.enabled) return;
    this.playTone(880, 0.06, 'square', (this.volume || 0.3) * 0.5);
  }

  // صوت انتهاء الوقت
  playTimeout() {
    if (!this.enabled) return;
    this.playTone(300, 0.18, 'sawtooth');
    setTimeout(() => this.playTone(220, 0.25, 'sawtooth'), 120);
  }
  
  // صوت الفوز
  playWin() {
    if (!this.enabled) return;
    
    // لحن فوز بسيط
    const melody = [
      { freq: 523, time: 0 },    // C
      { freq: 659, time: 150 },  // E
      { freq: 784, time: 300 },  // G
      { freq: 1047, time: 450 }, // C (أوكتاف أعلى)
    ];
    
    melody.forEach(note => {
      setTimeout(() => {
        this.playTone(note.freq, 0.3, 'triangle');
      }, note.time);
    });
  }
  
  // صوت زر
  playButtonClick() {
    if (!this.enabled) return;
    this.playTone(800, 0.05, 'square');
  }
  
  // تفعيل/تعطيل المؤثرات الصوتية
  toggle() {
    this.enabled = !this.enabled;
    return this.enabled;
  }
  
  // تغيير مستوى صوت المؤثرات
  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, value));
  }
  
  // تغيير مستوى صوت الموسيقى
  setMusicVolume(value) {
    this.musicVolume = Math.max(0, Math.min(1, value));
    if (this.egyptianMusic) {
      this.egyptianMusic.volume = this.musicVolume;
    }
  }
}

// إنشاء instance واحد
export const audioManager = new AudioManager();
