// 📄 notif.js — صوت إشعار
import { audioManager } from "./audioManager.js?v=1797984088";

let _unlocked = false;
let _pending = false;

function unlock() {
  if (_unlocked) return;
  // (3.6ب — مراجعة الصوت 2026-12-18) حدث لا يعدّه المتصفح إذناً (touchstart، Escape، رفع الإصبع بعد سحب الصفحة): لا ننشئ سياق
  // صوت معلّقاً بتحذير في الـconsole — ننتظر اللمسة الحقيقية
  try { if (navigator.userActivation && !navigator.userActivation.isActive) return; } catch {}
  _unlocked = true;
  const ctx = audioManager?.initAudioContext?.();
  if (ctx?.state === "suspended") {
    ctx.resume().then(() => {
      if (_pending) {
        _pending = false;
        playNotifSound();
      }
    }).catch(() => {});
  } else if (_pending) {
    _pending = false;
    playNotifSound();
  }
}

document.addEventListener("mousedown",  unlock);
document.addEventListener("touchend",   unlock);
document.addEventListener("click",      unlock);
document.addEventListener("keydown",    unlock);

export function playNotifSound() {
  // (3.6ب) الصوت يعمل أصلاً (التطبيق المثبّت بعد الرجوع بلا نقرة): لا ننتظر لمسة
  if (!_unlocked && audioManager?.audioContext?.state === "running") _unlocked = true;
  if (!_unlocked) {
    _pending = true;
    return;
  }
  const ctx = audioManager?.audioContext || audioManager?.initAudioContext?.();
  if (!ctx) {
    _pending = true;
    return;
  }
  // نعمل resume لو suspended
  const play = () => {
    try {
      ctx.__jzRan = true;
      const osc  = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = 880;
      osc.type = "sine";
      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.4);
    } catch(e) {}
  };
  if (ctx.state === "running") { play(); return; }
  if (ctx.state === "closed") return;
  // v39.2: "interrupted" (Safari على iOS) كـ"suspended" — نوقظه ثم نعزف، وما تأخر (ينتظر لمسة) يُسقط
  // (مراجعة v39.2 L1) كـplayTone: يُسقط فقط ما طُلب بلا لمسة بينما سياق عمل من قبل متوقف
  const t0 = Date.now();
  let inTap = false; try { inTap = !!(navigator.userActivation && navigator.userActivation.isActive); } catch {}
  const ranBefore = !!ctx.__jzRan;
  Promise.resolve(ctx.resume()).then(() => { if (ctx.state === "running" && (inTap || !ranBefore || Date.now() - t0 < 400)) play(); }).catch(() => {});
}
