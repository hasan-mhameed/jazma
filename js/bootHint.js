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
// v40.1 (فحصك 2026-12-24): وكنتُ أشاهد مباراة في هذا التبويب ("jazam.watch" في sessionStorage يكتبه onlineGame.js عند المشاهدة
// ويمحوه عند الخروج) — الشيء نفسه: لا شاشة دخول ولا قائمة قبل غطاء "جاري الرجوع للمشاهدة". الصيغة القديمة (نص) لا تُعاد
try {
  const w = JSON.parse(sessionStorage.getItem("jazam.watch") || "null"), wa = w && Date.now() - w.t;
  if (w && typeof w.c === "string" && typeof w.t === "number" && wa >= -60000 && wa < 3 * 3600 * 1000) {
    document.documentElement.classList.add("jz-resuming");
  }
} catch {}
