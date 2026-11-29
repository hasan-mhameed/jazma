// 📄 core/rtdbSetup.js — 3.3د: قاعدة البيانات عبر WebSocket وحده
// حين يتعذّر WebSocket كانت حزمة Firebase تنتقل لطريقة بديلة (long-polling) تحمّل سكربتات من خوادم *.firebaseio.com — فكان
// على سياسة CSP أن تسمح بسكربت من أي قاعدة Firebase في العالم (مراجعة 3.3د M1: قاعدة غريبة تعيد بياناتها كسكربت
// ?callback=…). الآن WebSocket وحده: السياسة لا تسمح بسكربت ولا إطار من firebaseio. الثمن: شبكة تمنع WebSocket كلياً
// (نادرة: بعض الشبكات المغلقة) لا تتصل — والطريقة البديلة كانت أبطأ من أن تصلح للعب أصلاً.
// يُستورد أولاً في main.js: يجب أن يسبق أي اتصال بالقاعدة (الحزمة تقرّر طريقتها عند أول اتصال).
import { forceWebSockets } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js";

forceWebSockets();
export const RTDB_WEBSOCKET_ONLY = true;
