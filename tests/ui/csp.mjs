// 3.3د: سياسة أمان المحتوى (CSP) — فحص ثابت: السياسة في index.html صارمة، والصفحة والشيفرة لا تحتاجان ما تمنعه،
// وكل مصدر خارجي تطلبه اللعبة أو حزمة Firebase مسموح — ولا شيء غيره. (الحَكَم الأخير: Chromium الحقيقي في tests/browser)
//
// لماذا كل مصدر في السياسة (والقائمة كاملة بالضبط في EXPECTED — أي تغيير في السطر يحتاج تعديلاً مقصوداً هنا، مراجعة 3.3د M2):
//   default-src 'self'                        كل ما لا يُذكر: من موقع اللعبة فقط
//   script-src  'self'                        شيفرتنا، وpixi من lib/ (لا من موقع آخر)
//               https://www.gstatic.com/firebasejs/10.12.0/   حزمة Firebase بنسختها (gstatic فيه غيرها)
//               https://apis.google.com/js/api.js و /_/scs/   مكتبة gapi وملحقاتها: يحمّلها Firebase لنافذة Google
//                                                              (وعلى الجوال وSafari عند فتح الصفحة)
//   connect-src 'self' identitytoolkit + securetoken (حساب Firebase) و wss://*.firebaseio.com (القاعدة وخوادمها الفرعية)
//   و gstatic/firebasejs/10.12.0/ (خرائط المصدر .js.map يطلبها DevTools وحده — فحص 3.3د البند 1، قرار المستخدم 2026-11-29)
//   img-src     'self' data: (أيقونة الصفحة data:,) و *.googleusercontent.com (صور حسابات Google — safeImageSrc)
//   style-src   'self'                        ملفات css فقط — لا style="…" ولا <style>
//   frame-src   jazma-e17c5.firebaseapp.com   إطار Firebase المخفي لنافذة Google
//   worker-src  'self'                        عامل الذكاء الاصطناعي وservice worker
//   object-src 'none'، base-uri 'none'، form-action 'self'
// لا 'unsafe-inline' ولا 'unsafe-eval' ولا data:/blob: للشيفرة. ولا سكربت ولا إطار من *.firebaseio.com: القاعدة عبر WebSocket وحده
// (js/core/rtdbSetup.js — مراجعة 3.3د M1: كانت قاعدة Firebase غريبة تستطيع أن تعيد بياناتها كسكربت ?callback=…).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';
import { PROJECT } from './guard.mjs';
import { loadProjectCsp, parseCsp, allows, matchesSource, readCspFromHtml } from '../shared/csp.mjs';

const SELF = 'https://jazam.example/jazma/index.html';   // أصل اللعبة (كموقعها على GitHub Pages) — 'self'
const EXPECTED = {
  'default-src': "'self'",
  'script-src': "'self' https://www.gstatic.com/firebasejs/10.12.0/ https://apis.google.com/js/api.js https://apis.google.com/_/scs/",
  'connect-src': "'self' https://www.gstatic.com/firebasejs/10.12.0/ https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss://*.firebaseio.com",
  'img-src': "'self' data: https://*.googleusercontent.com",
  'style-src': "'self'", 'font-src': "'self'", 'media-src': "'self'", 'worker-src': "'self'", 'manifest-src': "'self'",
  'frame-src': 'https://jazma-e17c5.firebaseapp.com',
  'object-src': "'none'", 'base-uri': "'none'", 'form-action': "'self'",
};
const SDK = fileURLToPath(new URL('../realsdk/node_modules/firebase', import.meta.url));   // حزمة الفحص (لا من JAZAM_DIR)

function checker(title) {
  const r = { title, pass: 0, fail: 0, notes: [] };
  r.ok = (cond, msg) => { if (cond) r.pass++; else { r.fail++; r.notes.push('❌ ' + msg); } };
  return r;
}
const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d =>
  d.isDirectory() ? jsFiles(path.join(dir, d.name)) : d.name.endsWith('.js') ? [path.join(dir, d.name)] : []);

// ── السياسة نفسها ──────────────────────────────────────────────────────
export function cspPolicyStrict() {
  const r = checker('3.3د: سياسة CSP في index.html — موجودة مرة واحدة قبل أي مورد، وصارمة: لا inline ولا eval ولا مصادر مفتوحة');
  const { html, count, policy, index, csp } = loadProjectCsp(PROJECT);
  r.ok(count === 1 && policy, `وسم CSP واحد بالضبط (وُجد ${count})`);
  if (!policy) return r;
  const head = html.slice(0, index);
  r.ok(/<meta charset="utf-8"\s*\/?>\s*(<!--[\s\S]*?-->\s*)?$/.test(head) && !/<(link|script|style|base)\b/i.test(head),
    'وسم CSP بعد charset مباشرة وقبل أي link/script/style (ما قبله لا تحكمه السياسة)');
  r.ok(csp['default-src']?.join(' ') === "'self'", "default-src 'self'");
  const S = csp['script-src'] || [];
  r.ok(S.includes("'self'") && !S.some(x => /^'(unsafe-inline|unsafe-eval|unsafe-hashes|wasm-unsafe-eval|strict-dynamic)'$/.test(x)),
    "script-src بلا 'unsafe-inline' ولا 'unsafe-eval' ولا 'strict-dynamic'");
  r.ok((csp['style-src'] || []).join(' ') === "'self'", "style-src 'self' وحده (لا style=\"…\" ولا <style>)");
  r.ok(csp['object-src']?.join(' ') === "'none'" && csp['base-uri']?.join(' ') === "'none'" && csp['form-action']?.join(' ') === "'self'",
    "object-src 'none'، base-uri 'none'، form-action 'self'");
  for (const d of ['worker-src', 'img-src', 'font-src', 'media-src', 'manifest-src', 'connect-src', 'frame-src'])
    r.ok(Array.isArray(csp[d]), `${d} مذكور صراحة (لا يُترك للاحتياط)`);
  const all = Object.entries(csp).flatMap(([d, l]) => l.map(x => [d, x]));
  r.ok(!all.some(([, x]) => x === '*' || /^(https?|wss?|blob|filesystem|javascript):$/i.test(x)), 'لا مصدر مفتوح (* أو https: أو blob: ...)');
  r.ok(!all.some(([d, x]) => x === 'data:' && d !== 'img-src'), 'data: للصور فقط (لا للشيفرة ولا العامل ولا الإطار)');
  r.ok(!all.some(([, x]) => /^(http|ws):\/\//i.test(x)), 'كل المصادر الخارجية https/wss');
  const wild = all.filter(([, x]) => x.includes('*')).map(([, x]) => x.replace(/^\w+:\/\//, ''));
  r.ok(all.filter(([, x]) => x.includes('*')).every(([d, x]) => (d === 'connect-src' && x === 'wss://*.firebaseio.com') || (d === 'img-src' && x === 'https://*.googleusercontent.com')),
    `النجمة لاتصال القاعدة (wss) وصور Google فقط — لا سكربت ولا إطار بنجمة (${[...new Set(wild)].join('، ')})`);
  r.ok(!/report-uri|frame-ancestors|sandbox/i.test(policy), 'لا توجيهات يتجاهلها المتصفح في وسم meta (frame-ancestors، report-uri، sandbox)');
  // القائمة كاملة بالضبط: لا مصدر زائد ولا ناقص ولا توجيه زائد (مراجعة 3.3د M2: كان ajax.googleapis.com يمرّ)
  const diff = [...new Set([...Object.keys(EXPECTED), ...Object.keys(csp)])].filter(d => (csp[d] || []).join(' ') !== EXPECTED[d]);
  r.ok(diff.length === 0, `السياسة تطابق القائمة المقصودة بالضبط — تختلف في: ${diff.map(d => `${d}: "${(csp[d] || []).join(' ')}"`).join(' | ')}`);
  return r;
}

// ── المطابِق نفسه (حتى لا يكون الفحص الثابت أجوف) ─────────────────────────────
export function cspMatcherSelfTest() {
  const r = checker('3.3د: مطابِق CSP في الفحوص يتبع المواصفة (النجمة، المسار، المنفذ، البروتوكول، self)');
  const M = (e, u) => matchesSource(e, u, SELF);
  r.ok(M('https://*.firebaseio.com', 'https://s-gke-1.firebaseio.com/.lp') && !M('https://*.firebaseio.com', 'https://firebaseio.com/x')
    && !M('https://*.firebaseio.com', 'https://evil-firebaseio.com/x') && !M('https://*.firebaseio.com', 'https://firebaseio.com.evil.example/x'),
    'النجمة: النطاقات الفرعية فقط، لا النطاق نفسه ولا الشبيه');
  r.ok(M('https://www.gstatic.com/firebasejs/', 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js')
    && !M('https://www.gstatic.com/firebasejs/', 'https://www.gstatic.com/other/x.js') && !M('https://a.com/x.js', 'https://a.com/x.jsy'),
    'المسار: المنتهي بـ/ بادئة، وغيره مطابقة تامة');
  r.ok(!M('https://a.com', 'https://a.com:8443/x') && M('https://a.com:*', 'https://a.com:8443/x') && !M('https://a.com', 'http://a.com/x'),
    'المنفذ والبروتوكول');
  r.ok(M("'self'", 'https://jazam.example/jazma/lib/pixi.min.js') && !M("'self'", 'https://evil.example/jazma/x.js') && M('data:', 'data:,') && !M('data:', 'blob:https://x/1'),
    "'self' والبروتوكول وحده");
  const csp = parseCsp("default-src 'self'; script-src https://a.com; frame-src https://f.com");
  r.ok(allows(csp, 'worker-src', 'https://a.com/w.js', SELF) && !allows(csp, 'worker-src', 'https://jazam.example/w.js', SELF)
    && allows(csp, 'img-src', 'https://jazam.example/i.png', SELF) && !allows(csp, 'img-src', 'https://a.com/i.png', SELF),
    'الاحتياط: worker-src من script-src، وimg-src من default-src');
  r.ok(readCspFromHtml('<meta http-equiv="Content-Security-Policy" content="a"><meta http-equiv="Content-Security-Policy" content="b">').count === 2,
    'يعدّ الوسوم المكرّرة');
  return r;
}

// ── الصفحة: لا شيء تمنعه السياسة ─────────────────────────────────────────
export function cspPageClean() {
  const r = checker('3.3د: index.html — لا شيفرة ولا تنسيق مضمّنان، وكل سكربت ومورد من ملفات اللعبة (pixi من lib/)');
  const { html } = loadProjectCsp(PROJECT);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  r.ok(scripts.length >= 3 && scripts.every(m => /\ssrc="/.test(m[1]) && m[2].trim() === ''), 'كل <script> بملف (src) ولا نص داخله');
  const srcs = scripts.map(m => (m[1].match(/\ssrc="([^"]+)"/) || [])[1]);
  r.ok(srcs.every(s => s && !/^[a-z]+:|^\/\//i.test(s)), `كل السكربتات من موقع اللعبة: ${srcs.join('، ')}`);
  r.ok(srcs.every(s => fs.existsSync(path.join(PROJECT, s.split('?')[0]))), 'ملفات السكربتات موجودة');
  const iP = srcs.findIndex(s => /^lib\/pixi\.min\.js/.test(s)), iU = srcs.findIndex(s => /^lib\/pixi-unsafe-eval\.min\.js/.test(s)),
    iM = srcs.findIndex(s => /^js\/main\.js/.test(s));
  r.ok(iP >= 0 && iU === iP + 1 && iM > iU, 'الترتيب: pixi ثم حزمة "بلا eval" ثم main.js');
  r.ok(!/cdn\.jsdelivr|unpkg|cdnjs/i.test(html), 'لا مكتبات من مواقع أخرى (كان pixi من cdn.jsdelivr.net)');
  r.ok(!/\sstyle\s*=/i.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'لا style="…" في الصفحة');
  r.ok(!/<style\b/i.test(html), 'لا <style> في الصفحة');
  r.ok(!/\son[a-z]+\s*=/i.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'لا onclick=… ولا أي معالج مضمّن');
  r.ok(!/javascript:/i.test(html), 'لا روابط javascript:');
  const links = [...html.matchAll(/<link\b[^>]*\shref="([^"]+)"/gi)].map(m => m[1]);
  // كل رابط مورد في أي وسم (src، srcset، poster، data، action…) — من الموقع أو data:، إلا روابط التنقّل <a href>
  const attrs = [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\w+)\b[^>]*?\s(src|srcset|poster|data|action|formaction|background|href)\s*=\s*["']?([^"'\s>]+)/gi)]
    .filter(m => !(m[1].toLowerCase() === 'a' && m[2].toLowerCase() === 'href')).map(m => `${m[1]} ${m[2]}=${m[3]}`);
  const extAttr = attrs.filter(a => /=(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(a) && !/=data:,$/.test(a));
  r.ok(extAttr.length === 0, `مورد من موقع آخر في الصفحة: ${extAttr.join(' | ')}`);
  r.ok(links.every(h => h === 'data:,' || (!/^[a-z]+:|^\/\//i.test(h) && fs.existsSync(path.join(PROJECT, h.split('?')[0])))),
    `الروابط (css، manifest، أيقونات) من الموقع وموجودة: ${links.length}`);
  for (const f of ['lib/pixi.min.js', 'lib/pixi-unsafe-eval.min.js']) {
    const s = fs.existsSync(path.join(PROJECT, f)) ? fs.readFileSync(path.join(PROJECT, f), 'utf8') : '';
    r.ok(/PixiJS - v8\.1\.0/.test(s.slice(0, 200)) && /MIT License/.test(s.slice(0, 300)) && !/sourceMappingURL/.test(s),
      `${f}: PixiJS 8.1.0 نفسه (برأس الترخيص، بلا سطر خريطة المصدر)`);
  }
  r.ok(fs.existsSync(path.join(PROJECT, 'lib/PIXI_LICENSE.txt')), 'ترخيص pixi (MIT) مع الملفات');
  // GitHub Pages (Jekyll) لا ينشر مجلدات vendor وnode_modules ولا ما يبدأ بـ_ أو . أو # (ولا يوجد .nojekyll) — ملف فيها = 404 على الموقع
  // (كان pixi في vendor/ أولاً — لكان سقط على الموقع وحده، والفحوص المحلية ناجحة)
  const jekyllDrops = (p) => p.split('?')[0].split('/').some((seg, i, a) => (seg !== '.' && seg !== '..' && /^(_|\.|#)/.test(seg)) || (i < a.length - 1 && /^(vendor|node_modules)$/i.test(seg)) || seg.endsWith('~'));
  const served = [...srcs, ...links.filter(h => h !== 'data:,'), 'service-worker.js', 'js/ai/aiWorker.js'];
  r.ok(fs.existsSync(path.join(PROJECT, '.nojekyll')), 'ملف .nojekyll في جذر الموقع: GitHub Pages ينشر الملفات كما هي (لا يحوّل ملفات .md إلى صفحات بلا سياسة، ولا يسقط مجلدات، ولا يفشل النشر بنص {{ }})');
  r.ok(served.every(p => !jekyllDrops(p)),
    `لا ملف تحمّله الصفحة في مجلد لا ينشره GitHub Pages (vendor، node_modules، _…): ${served.filter(jekyllDrops).join('، ')}`);
  // موارد اللعبة نفسها (من موقعها) تسمحها السياسة: الشيفرة والعامل وservice worker والأصوات والصور والتنسيق والـmanifest
  const { csp } = loadProjectCsp(PROJECT);
  const own = [['script-src', 'lib/pixi.min.js?v=8.1.0'], ['script-src', 'js/main.js?v=1'], ['worker-src', 'js/ai/aiWorker.js?v=1'], ['worker-src', 'service-worker.js'],
    ['media-src', 'sounds/notif.wav'], ['media-src', 'sounds/egypt-music.mp3'], ['connect-src', 'sounds/notif.wav'], ['img-src', 'images/google.svg'], ['img-src', 'images/icon-192.png'],
    ['style-src', 'css/style.css'], ['manifest-src', 'manifest.json']];
  const ownBad = own.filter(([d, f]) => !allows(csp, d, new URL(f, SELF).href, SELF));
  r.ok(ownBad.length === 0, `موارد اللعبة تمنعها السياسة: ${ownBad.map(x => x.join(' ')).join(' | ')}`);
  r.ok(['sounds/notif.wav', 'sounds/egypt-music.mp3', 'images/google.svg', 'js/ai/aiWorker.js', 'service-worker.js', 'manifest.json'].every(f => fs.existsSync(path.join(PROJECT, f))),
    'والملفات نفسها موجودة');
  const css = fs.readdirSync(path.join(PROJECT, 'css')).filter(f => f.endsWith('.css')).map(f => fs.readFileSync(path.join(PROJECT, 'css', f), 'utf8')).join('\n');
  r.ok(!/@import/i.test(css) && [...css.matchAll(/url\(\s*['"]?([^'")]+)/gi)].every(m => /^data:|^[^:]+$/.test(m[1])), 'ملفات css بلا @import ولا صور/خطوط من مواقع أخرى');
  const st = fs.readFileSync(path.join(PROJECT, 'css/style.css'), 'utf8');
  const RULES = {   // كل قاعدة بخصائص التنسيق المضمّن الذي حلّت محله
    '#password-strength': 'font-size: 0.85rem; margin-top: -6px; margin-bottom: 10px; min-height: 18px; text-align: right;',
    '#timer-mode-row': 'margin-top: 8px;',
    '#upgrade-box #upgrade-google-btn': 'width: 100%; margin-bottom: 12px;',
    '#upgrade-box #upgrade-name, #upgrade-box #upgrade-email, #upgrade-box #upgrade-password': 'width: 100%; margin-bottom: 8px;',
    '#upgrade-box #upgrade-email-btn': 'width: 100%;',
    '#upgrade-box #upgrade-error': 'margin-top: 8px;',
    '#upgrade-box #upgrade-close': 'margin-top: 12px; background: none; border: none; color: #666; cursor: pointer; width: 100%;',
    // (v41.0: اللون داكن — الشارة على خلفية بيضاء كانت باهتة لا تُقرأ)
    '#winner-details .exit-badge': 'font-size: 0.8rem; background: rgba(248,113,113,0.2); color: #b91c1c; padding: 1px 7px; border-radius: 8px; border: 1px solid #f8717155;',
    'iframe[src*="/__/auth/iframe"]': 'position: absolute; top: -100px; width: 1px; height: 1px; border: 0;',
    'html[hidden]': 'display: none !important;',   // اللعبة داخل إطار صفحة أخرى (main.js)
  };
  const lost = Object.entries(RULES).filter(([sel, body]) => !st.includes(`${sel} { ${body} }`)).map(([sel]) => sel);
  r.ok(lost.length === 0, `التنسيق المضمّن السابق صار قواعد في style.css بالقيم نفسها — ناقص: ${lost.join(' | ')}`);
  return r;
}

// ── الشيفرة: لا تبني ما تمنعه السياسة، وكل رابط خارجي فيها مسموح ────────────────────
const HTML_BAD = [
  [/(^|[\s"'`])style\s*=/i, 'style="…" في HTML'],
  [/<style[\s>]/i, '<style>'],
  [/<script[\s>]/i, '<script> في HTML'],
  [/\son[a-z]+\s*=\s*["'`$]/i, 'معالج مضمّن onclick="…"'],
  [/<[a-z][^>]*\son[a-z]+\s*=/i, 'معالج مضمّن في وسم (ولو بلا علامات: <img onerror=…>)'],
  [/javascript:/i, 'رابط javascript:'],
];
// كل مضيف خارجي يظهر في الشيفرة → بماذا يُحمَّل (يجب أن تسمحه السياسة). مضيف جديد بلا سطر هنا = فشل: أضفه للسياسة وهنا
const HOST_USE = [
  [/^www\.gstatic\.com$/, (u) => [['script-src', u]]],
  [/\.firebaseio\.com$/, (u) => { const h = new URL(u).host; return [['connect-src', `wss://${h}/.ws?v=5`]]; }],   // WebSocket وحده (rtdbSetup.js)
  [/^www\.w3\.org$/, () => []],   // xmlns في SVG — اسم لا تحميل
];
export function cspCodeClean() {
  const r = checker('3.3د: شيفرة js/ — لا تبني style="…" ولا <style>/<script> ولا eval، وكل رابط خارجي فيها تسمحه السياسة');
  const { csp } = loadProjectCsp(PROJECT);
  const files = jsFiles(path.join(PROJECT, 'js'));
  const bad = [], urls = new Map(), authDomains = new Set();
  for (const f of files) {
    const rel = path.relative(PROJECT, f), src = fs.readFileSync(f, 'utf8');
    let ast; try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); }
    catch (e) { bad.push(`${rel}: لا يُقرأ (${e.message})`); continue; }
    const where = (n) => `${rel}:${n.loc.start.line}`;
    const text = (s, n) => {
      for (const [re, what] of HTML_BAD) if (re.test(s)) bad.push(`${where(n)} ${what}`);
      for (const m of s.matchAll(/\b(https?|wss?):\/\/[^\s"'`<>)\\]+/g)) urls.set(m[0], where(n));
    };
    walk.full(ast, (n) => {
      if (n.type === 'Literal' && typeof n.value === 'string') text(n.value, n);
      // القالب كاملاً (أجزاؤه موصولة) — فيُرى <img src=${x} onerror=${y}> وسماً واحداً
      if (n.type === 'TemplateLiteral') text(n.quasis.map(q => q.value.cooked ?? q.value.raw).join('X'), n);
      if (n.type === 'Property' && (n.key.name === 'authDomain' || n.key.value === 'authDomain') && typeof n.value.value === 'string') authDomains.add(n.value.value);
      if (n.type === 'CallExpression' || n.type === 'NewExpression') {
        const c = n.callee, a0 = n.arguments[0];
        const lit = a0 && a0.type === 'Literal' ? String(a0.value) : null;
        const prop = c.type === 'MemberExpression' ? (c.property.name || c.property.value) : null;
        if (c.type === 'Identifier' && (c.name === 'eval' || c.name === 'Function')) bad.push(`${where(n)} ${c.name}()`);
        if (c.type === 'Identifier' && /^set(Timeout|Interval)$/.test(c.name) && a0 && (a0.type === 'Literal' || a0.type === 'TemplateLiteral')) bad.push(`${where(n)} ${c.name} بنص`);
        if (prop === 'setAttribute' && lit && (/^style$/i.test(lit) || /^on/i.test(lit))) bad.push(`${where(n)} setAttribute("${lit}")`);
        if (prop === 'createElement' && lit && /^(style|script)$/i.test(lit)) bad.push(`${where(n)} createElement("${lit}")`);
        if ((prop === 'write' || prop === 'writeln') && c.object.name === 'document') bad.push(`${where(n)} document.write`);
      }
    });
  }
  r.ok(files.length >= 40, `قُرئت ${files.length} ملفاً`);
  r.ok(bad.length === 0, `مواضع تمنعها السياسة: ${bad.slice(0, 8).join(' | ')}`);
  const unknown = [], blocked = [];
  for (const [u, at] of urls) {
    let host; try { host = new URL(u).host; } catch { continue; }
    const use = HOST_USE.find(([re]) => re.test(host));
    if (!use) { unknown.push(`${u} (${at})`); continue; }
    for (const [d, x] of use[1](u)) if (!allows(csp, d, x, SELF)) blocked.push(`${d} ${x} (${at})`);
  }
  r.ok(urls.size >= 5, `روابط خارجية في الشيفرة: ${urls.size}`);
  r.ok(unknown.length === 0, `مضيف خارجي جديد في الشيفرة — أضفه للسياسة ولجدول HOST_USE: ${unknown.join(' | ')}`);
  r.ok(blocked.length === 0, `روابط في الشيفرة تمنعها السياسة: ${blocked.join(' | ')}`);
  r.ok(authDomains.size === 1 && [...authDomains].every(d => allows(csp, 'frame-src', `https://${d}/__/auth/iframe?apiKey=x`, SELF)),
    `إطار تسجيل الدخول (authDomain: ${[...authDomains].join('، ')}) تسمحه frame-src`);
  // صور الحسابات: ما يقبله safeImageSrc تسمحه img-src
  const st = fs.readFileSync(path.join(PROJECT, 'js/ui/safeText.js'), 'utf8');
  r.ok(/PHOTO_HOST = \/\(\^\|\\\.\)googleusercontent\\\.com\$\/i/.test(st)
    && ['https://lh3.googleusercontent.com/a/x=s96-c', 'https://lh5.googleusercontent.com/-x/photo.jpg'].every(u => allows(csp, 'img-src', u, SELF)),
    'صور حسابات Google (lh3/lh5.googleusercontent.com — ما يقبله safeImageSrc) تسمحها img-src');
  // التنسيق المتغيّر صار من JS (CSSOM — لا تمنعه السياسة)
  const ach = fs.readFileSync(path.join(PROJECT, 'js/ui/achievementsUI.js'), 'utf8'), gd = fs.readFileSync(path.join(PROJECT, 'js/ui/guideUI.js'), 'utf8');
  r.ok(/querySelector\('\.ach-progress-fill'\)\.style\.width = pct \+ '%'/.test(ach) && /kind\.style\.color = item\.kindColor/.test(gd),
    'عرض شريط الإنجازات وألوان نوع الأداة من JS (element.style) لا من style="…"');
  return r;
}

// ── حزمة Firebase نفسها (النسخة المستعملة): ما تحمّله تسمحه السياسة ─────────────────────
export function cspFirebaseNeeds() {
  const r = checker('3.3د: ما تحمّله حزمة Firebase 10.12.0 (الحساب، نافذة Google، القاعدة وخوادمها) تسمحه السياسة، والقاعدة عبر WebSocket وحده');
  const { csp } = loadProjectCsp(PROJECT);
  const ver = JSON.parse(fs.readFileSync(path.join(SDK, 'package.json'), 'utf8')).version;
  const used = new Set();
  for (const f of jsFiles(path.join(PROJECT, 'js'))) for (const m of fs.readFileSync(f, 'utf8').matchAll(/gstatic\.com\/firebasejs\/([\d.]+)\//g)) used.add(m[1]);
  r.ok(used.size === 1 && used.has(ver), `الشيفرة تستورد ${[...used].join('،')} — والحزمة المفحوصة ${ver}`);
  const auth = fs.readFileSync(path.join(SDK, 'firebase-auth.js'), 'utf8');
  r.ok(auth.includes('gapiScript:"https://apis.google.com/js/api.js"') && auth.includes('"identitytoolkit.googleapis.com"') && auth.includes('"securetoken.googleapis.com"'),
    'الحزمة نفسها تذكر مكتبة gapi وخادمي الحساب (فإن تغيّرت في ترقية يظهر هنا)');
  const need = [
    ['script-src', 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js', 'الحزمة'],
    ['script-src', 'https://apis.google.com/js/api.js?onload=__iframefcb123', 'gapi'],
    ['script-src', 'https://apis.google.com/_/scs/abc-static/_/js/k=gapi.lb.en.x/m=gapi_iframes/rt=j', 'ملحقات gapi'],
    ['frame-src', 'https://jazma-e17c5.firebaseapp.com/__/auth/iframe?apiKey=x&appName=%5BDEFAULT%5D', 'إطار الحساب'],
    ['connect-src', 'https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=x', 'إنشاء ضيف/حساب'],
    ['connect-src', 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=x', 'قراءة الحساب'],
    ['connect-src', 'https://securetoken.googleapis.com/v1/token?key=x', 'تجديد الرمز'],
    ['connect-src', 'https://www.gstatic.com/firebasejs/10.12.0/firebase-database.js.map', 'خريطة مصدر الحزمة (يطلبها DevTools — فحص 3.3د البند 1)'],
    ['connect-src', 'wss://jazma-e17c5-default-rtdb.firebaseio.com/.ws?v=5&ns=jazma-e17c5-default-rtdb', 'القاعدة'],
    ['connect-src', 'wss://s-gke-usc1-nssi4-53.firebaseio.com/.ws?v=5&ns=jazma-e17c5-default-rtdb', 'خادم فرعي (من الفحص اليدوي)'],
    ['img-src', 'data:,', 'أيقونة الصفحة'],
  ];
  for (const [d, u, what] of need) r.ok(allows(csp, d, u, SELF), `${what}: ${d} تسمح ${u}`);
  // long-polling مُطفأ (rtdbSetup.js) فسكربتاته وإطاره ممنوعة — ولا سكربت من أي قاعدة Firebase (?callback=)
  for (const u of ['https://s-gke-usc1-nssi4-53.firebaseio.com/.lp?start=t&ser=1&cb=1&v=5', 'https://evil-default-rtdb.firebaseio.com/x.json?callback=document.write'])
    r.ok(!allows(csp, 'script-src', u, SELF), `سكربت من خادم قاعدة ممنوع: ${u}`);
  r.ok(!allows(csp, 'frame-src', 'https://s-gke-usc1-nssi4-53.firebaseio.com/.lp?dframe=t&id=1&pw=2', SELF), 'إطار long-polling ممنوع');
  const setup = fs.readFileSync(path.join(PROJECT, 'js/core/rtdbSetup.js'), 'utf8'), main = fs.readFileSync(path.join(PROJECT, 'js/main.js'), 'utf8');
  r.ok(/^import \{ forceWebSockets \} from "https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/firebase-database\.js";\s*\n\s*forceWebSockets\(\);/m.test(setup),
    'rtdbSetup.js يطفئ long-polling (forceWebSockets) عند تحميله');
  const firstImport = (main.match(/^import\b[^\n]*$/m) || [''])[0];
  r.ok(/from "\.\/core\/rtdbSetup\.js(\?v=\d+)?";$/.test(firstImport), `وهو أول ما تستورده main.js — قبل أي اتصال بالقاعدة (${firstImport.slice(0, 60)})`);
  r.ok(/if \(window\.top !== window\.self\) \{\s*document\.documentElement\.hidden = true;/.test(main), 'اللعبة داخل إطار صفحة أخرى تُخفى (بديل frame-ancestors في meta)');
  // وما لا نستعمله يبقى ممنوعاً (reCAPTCHA للهاتف/حماية الإيميل — غير مفعّلة؛ إن فُعّلت يوماً تُضاف للسياسة)
  r.ok(!allows(csp, 'script-src', 'https://www.google.com/recaptcha/api.js', SELF), 'reCAPTCHA غير مسموح (غير مستعمل — حدّ موثّق)');
  return r;
}

// ── ما يجب أن يُمنع ───────────────────────────────────────────────────
export function cspBlocksBad() {
  const r = checker('3.3د: السياسة تمنع ما ليس لنا — سكربت أو صورة أو اتصال أو إطار من موقع آخر، وحتى أجزاء أخرى من gstatic وgoogleapis');
  const { csp } = loadProjectCsp(PROJECT);
  const deny = [
    ['script-src', 'https://evil.example/x.js'], ['script-src', 'https://cdn.jsdelivr.net/npm/pixi.js@8.1.0/dist/pixi.min.js'],
    ['script-src', 'https://www.gstatic.com/other/lib.js'], ['script-src', 'https://www.gstatic.com/firebasejs/9.0.0/firebase-app.js'],
    ['script-src', 'https://firebaseio.com.evil.example/.lp'], ['script-src', 'https://evil-default-rtdb.firebaseio.com/x.json?callback=alert'],
    ['script-src', 'https://apis.google.com/js/client.js?onload=x'], ['script-src', 'https://ajax.googleapis.com/ajax/libs/angularjs/1.0.8/angular.js'],
    ['frame-src', 'https://apis.google.com/x'], ['frame-src', 'https://x.firebaseio.com/.lp?dframe=t'], ['connect-src', 'https://api.attacker.example/x'],
    ['script-src', 'http://jazma-e17c5-default-rtdb.firebaseio.com/.lp'], ['script-src', 'data:text/javascript,1'],
    ['script-src', 'https://jazam.example.evil.example/x.js'], ['worker-src', 'blob:https://jazam.example/1'],
    ['connect-src', 'https://storage.googleapis.com/bucket/x'], ['connect-src', 'https://evil.example/collect'], ['connect-src', 'wss://evil.example/ws'],
    ['img-src', 'https://evil.example/p.png'], ['img-src', 'https://googleusercontent.com.evil.example/p.png'],
    ['frame-src', 'https://evil.example/'], ['frame-src', 'https://other-project.firebaseapp.com/__/auth/iframe'],
    ['object-src', 'https://jazam.example/x.swf'], ['base-uri', 'https://jazam.example/'], ['style-src', 'https://evil.example/x.css'],
    ['font-src', 'https://fonts.gstatic.com/x.woff2'], ['form-action', 'https://evil.example/login'],
    // الاتصال بـgstatic لخرائط المصدر فقط من مسار الحزمة بنسختها — لا gstatic كله ولا نسخة أخرى
    ['connect-src', 'https://www.gstatic.com/other/x.json'], ['connect-src', 'https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js.map'],
  ];
  for (const [d, u] of deny) r.ok(!allows(csp, d, u, SELF), `يجب أن يُمنع: ${d} ${u}`);
  return r;
}

export const CSP_ALL = [cspPolicyStrict, cspMatcherSelfTest, cspPageClean, cspCodeClean, cspFirebaseNeeds, cspBlocksBad];
