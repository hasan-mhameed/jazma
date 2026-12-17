// 📄 bootHint.js — 3.6ب (قرار 2026-12-16، ومراجعته): يُحمَّل في <head> قبل أي رسم.
// كنتُ في مباراة على هذا الجهاز (تلميح "jz_match" يكتبه firebase.js عند بدء المباراة ويمحوه بنهايتها): تُخفى شاشتا الدخول
// والقائمة حتى يظهر غطاء "جاري الرجوع" (main.js — bootResumeCover يرفع العلامة). تلميح عرض فقط بلا أي قرار.
// احتياط: إن لم يعمل main.js تظهر الشاشتان بعد 4 ثوانٍ وحدهما (css/style.css — jz-reveal)
try {
  const v = JSON.parse(localStorage.getItem("jz_match") || "null"), age = v && Date.now() - v.t;
  if (v && typeof v.u === "string" && typeof v.t === "number" && age >= -60000 && age < 2 * 3600 * 1000) {
    document.documentElement.classList.add("jz-resuming");
  }
} catch {}
