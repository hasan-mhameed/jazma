// محرّك صغير لقواعد أمان Firebase Realtime Database (v36.1 — الخطوة 1.13)
// يطبّق ملف القواعد نفسه الذي يُنشر (database.rules.json) داخل الخوادم الوهمية للفحوص: Firebase الوهمي في tests/ui
// والخادم الوهمي للحزمة الحقيقية في tests/realsdk — فما ترفضه القواعد في الإنتاج يُرفض في الفحص (permission_denied).
//
// ما يغطيه (كما في توثيق Firebase):
//  • .read/.write تتتالى من الجذر نزولاً: يكفي أن يسمح أي مستوى من الجذر حتى المسار المقصود؛ القواعد الأعمق لا تمنح
//    صلاحية على مسار أعلى منها (كتابة users/ب كاملة لا تسمح بها قاعدة users/ب/friendRequests/$x).
//  • متغيرات $ (مفتاح واحد بديل لكل مستوى، والمفتاح الصريح يسبقه)، و auth و now و root و data و newData.
//  • الكتابة متعددة المسارات تُقيَّم كل مسار فيها على البيانات الجديدة كلها، وتُرفض كلها إن رُفض واحد (ذرّية).
//  • .validate: على المسار المكتوب وما تحته وعلى آبائه، حيث توجد بيانات جديدة (لا على الحذف) — 3.3أ-3: الآباء أُضيفوا.
//  • خطأ أثناء التقييم (مثل auth.uid وauth فارغ) = رفض، والنتيجة يجب أن تكون true بالضبط.
//  • دوال النصوص التي تستعملها قواعدنا (3.3أ-3 — مفتاح المحادثة): beginsWith وendsWith وcontains وreplace (كل التكرارات،
//    كما في توثيق Firebase) وtoLowerCase/toUpperCase وlength والجمع بـ+ — تُترجم لما يقابلها في JS.
//  • 3.3ج-5ب: القراءة باستعلام (query.*) — canRead(..., { query }) بأسماء Firebase: orderByKey/orderByValue/orderByPriority
//    (منطقي) وorderByChild وstartAt وendAt وequalTo وlimitToFirst وlimitToLast (null حين لا تُضبط). قراءة بلا استعلام = كلها
//    null/false. ومقارنة null برقم في Firebase ليست true (أنواع مختلفة) بينما JS يجعل null <= 10 صحيحاً — فقواعدنا تكتب
//    "!= null &&" قبل كل مقارنة حدّ، والمحرّك يرفض قاعدة قراءة تقارن query.* بلا هذا الفحص (حارس أدناه).
//  • 3.3ج-5ج: child() بمسار من البيانات — غير النص الصالح خطأ (= رفض) كما في Firebase.
//  • 3.8أ: matches(/…/) على نص، بتعبير حرفي بلا خيارات (غير النص خطأ = رفض).
// غير مغطّى (لا تستعمله قواعدنا): الأولويات.

import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
// محلّل JavaScript (من حزمة فحوص tests/ui) — لتحويل المقارنات < > <= >= إلى دلالة Google (3.3هـ)
const acorn = createRequire(new URL('../ui/package.json', import.meta.url))('acorn');

// 3.3هـ: تسجيل كل سؤال يُسأل للمحرّك (JAZAM_RULES_RECORD=ملف) — تُعاد الأسئلة نفسها على محرّك Google الرسمي (Emulator) وتُقارن الأجوبة.
// JAZAM_RULES_SRC: اسم الطبقة التي سألت (للتقرير). لا أثر لهذا حين لا يُضبط المتغيّر.
const REC = (typeof process !== 'undefined' && process.env && process.env.JAZAM_RULES_RECORD) || null;
const recRules = new Map();
function rulesId(rules) {
  const j = JSON.stringify(rules);
  let id = recRules.get(j);
  if (!id) {
    id = crypto.createHash('sha1').update(j).digest('hex').slice(0, 12);
    recRules.set(j, id);
    try { fs.appendFileSync(REC, JSON.stringify({ k: 'rules', id, rules }) + '\n'); } catch {}
  }
  return id;
}
function record(o) {
  if (!REC) return;
  try { fs.appendFileSync(REC, JSON.stringify({ ...o, rh: rulesId(o.rules), rules: undefined, src: process.env.JAZAM_RULES_SRC || '' }) + '\n'); } catch {}
}

const parts = p => String(p ?? '').split('/').filter(Boolean);
const clone = v => (v == null ? null : JSON.parse(JSON.stringify(v)));
const isSV = v => v && typeof v === 'object' && !Array.isArray(v) && v['.sv'] === 'timestamp';

function normalize(v, now) {
  if (isSV(v)) return now;
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) v = Object.fromEntries(v.map((x, i) => [i, x]));
  if (typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) { const n = normalize(v[k], now); if (n !== null) o[k] = n; }
    return Object.keys(o).length ? o : null;
  }
  return v;
}
function getAt(root, ps) {
  let c = root;
  for (const k of ps) { if (c == null || typeof c !== 'object') return null; c = c[k]; if (c === undefined) return null; }
  return c ?? null;
}
/** نسخة جديدة من الجذر بعد كتابة value عند ps (مع حذف العقد الفارغة كما يفعل Firebase) */
export function applyWrite(root, path, value, now = Date.now()) {
  const ps = parts(path);
  const v = normalize(clone(value), now);
  if (!ps.length) return v;
  const out = clone(root) ?? {};
  let cur = out; const stack = [];
  for (let i = 0; i < ps.length - 1; i++) {
    const k = ps[i];
    if (cur[k] == null || typeof cur[k] !== 'object') { if (v === null) return normalize(out, now); cur[k] = {}; }
    stack.push([cur, k]); cur = cur[k];
  }
  const last = ps[ps.length - 1];
  if (v === null) delete cur[last]; else cur[last] = v;
  for (let i = stack.length - 1; i >= 0; i--) {
    const [par, k] = stack[i];
    if (par[k] && typeof par[k] === 'object' && !Object.keys(par[k]).length) delete par[k];
  }
  return Object.keys(out).length ? out : null;
}

class RuleSnap {
  constructor(root, ps) { this._root = root; this._ps = ps; }
  // 3.3ج-5ج: child() بقيمة من البيانات (رقم الغرفة من ageCode، والتذكرة من roomAge): Firebase يخطئ (= رفض) حين لا تكون نصاً
  // صالحاً — null أو رقم أو نص فارغ أو فيه . $ # [ ] — بينما String(null) هنا كان يعطي "null" فيمرّ ما يُرفض في الإنتاج
  child(p) {
    if (typeof p !== 'string' || !p || /[.$#\[\]\u0000-\u001f\u007f]/.test(p)) throw new Error('rulesEngine: child() بمسار غير صالح: ' + JSON.stringify(p));
    return new RuleSnap(this._root, this._ps.concat(parts(p)));
  }
  parent() { return new RuleSnap(this._root, this._ps.slice(0, -1)); }
  exists() { return getAt(this._root, this._ps) !== null; }
  val() { return clone(getAt(this._root, this._ps)); }
  hasChild(p) { return this.child(p).exists(); }
  hasChildren(keys) {
    const v = getAt(this._root, this._ps);
    if (!v || typeof v !== 'object') return false;
    return Array.isArray(keys) ? keys.every(k => this.child(k).exists()) : Object.keys(v).length > 0;
  }
  isString() { return typeof getAt(this._root, this._ps) === 'string'; }
  isNumber() { return typeof getAt(this._root, this._ps) === 'number'; }
  isBoolean() { return typeof getAt(this._root, this._ps) === 'boolean'; }
  getPriority() { return null; }
}

// دوال النصوص في لغة القواعد ← ما يقابلها في JS (replace في Firebase يبدّل كل التكرارات = replaceAll)
const STRING_FNS = { beginsWith: 'startsWith', endsWith: 'endsWith', contains: 'includes', replace: 'replaceAll' };
// أسماء JS ليست في لغة قواعد Firebase: لو كُتبت في القواعد لنجحت الفحوص هنا ورفض Firebase النشر — نرفضها هنا أولاً
const JS_ONLY = /\.(startsWith|includes|replaceAll|slice|substring|substr|indexOf|lastIndexOf|split|trim|padStart|padEnd|charAt|at|map|filter|some|every|keys)\(/;
function toJS(expr) {
  if (JS_ONLY.test(expr)) throw new Error('rulesEngine: دالة JS ليست في لغة قواعد Firebase: ' + expr.match(JS_ONLY)[0]);
  return relToGoogle(String(expr).replace(/\.(beginsWith|endsWith|contains|replace)\(/g, (_, f) => '.' + STRING_FNS[f] + '('));
}

// 3.3هـ — من الإعادة على محرّك Google الرسمي (2026-12-01): المقارنة < > <= >= بين قيمتين ليستا رقمين أو نصين من النوع نفسه
// (null، أو نص برقم، أو قيمة منطقية) **خطأ** عند Google يُسقط القاعدة كلها (= رفض)، لا false كما في JS — فـ!(null > 5) وX > 5 || Y
// كانتا تُقبلان هنا وتُرفضان في الإنتاج، و(null < 5) كانت true هنا (JS يحوّل null إلى 0). كل مقارنة تمرّ الآن بـ__rel: يرمي إلا
// بين رقمين أو نصين. (التقصير في && و|| و?: يبقى كما في JS — فما لا يُقيَّم لا يرمي)
export function __rel(op, a, b) {
  const ok = (typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string');
  if (!ok) throw new Error(`rulesEngine: مقارنة ${op} بين ${a === null ? 'null' : typeof a} و${b === null ? 'null' : typeof b} — خطأ عند Google`);
  return op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b;
}
// 3.3هـ — الجولة الثانية (2026-12-01): == و!= صارمتان عند Google (لا تحويل بين '1' و1)، وnull + نص خطأ، وقاعدة فيها
// مقارنة < > مع true/false/null حرفياً يرفض Google حفظها ("Invalid > expression: right operand must be a number or string")
// الجولة الثالثة (2026-12-02): true + 'x' ليست 'truex' عند Google — + يقبل رقماً ونصاً فقط (رقم+رقم جمع، وفيه نص = وصل)؛
// منطقي أو null أو كائن ← خطأ = رفض (الجولة الرابعة تفرّق بين الخطأ ونص آخر)
const ADDABLE = (x) => typeof x === 'number' || typeof x === 'string';
export function __add(a, b) {
  if (!ADDABLE(a) || !ADDABLE(b)) {
    const t = (x) => (x === null ? 'null' : x === undefined ? 'undefined' : typeof x);
    throw new Error(`rulesEngine: + بين ${t(a)} و${t(b)} — خطأ عند Google (رقم ونص فقط)`);
  }
  return a + b;
}
// 3.6أ: - و* و/ و% لرقمين فقط — JS يحسب null - 5 = -5 و(now - null) * 2 = now*2 بلا خطأ، فتمرّ شروط مثل "(now - away) * 2 >= 30000"
// هنا وغيابٌ غير مكتوب؛ والمرجّح عند Google خطأ يُسقط القاعدة (كـ+ مع منطقي أو null — الجولة الثالثة). المحرّك يرمي (= رفض)،
// وفحوص الدلالة في حزمة الـEmulator (الجولة الخامسة: mul*/div*/minus*) تثبت جواب Google
export function __num(op, a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') {
    const t = (x) => (x === null ? 'null' : x === undefined ? 'undefined' : typeof x);
    throw new Error(`rulesEngine: ${op} بين ${t(a)} و${t(b)} — خطأ عند Google (أرقام فقط)`);
  }
  return op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : a % b;
}
// 3.8أ: نص.matches(/…/) — المفتاح $n في سجل المباراة أربعة أرقام
export function __match(s, re) {
  if (typeof s !== 'string') throw new Error('rulesEngine: matches على غير نص — خطأ عند Google');
  return re.test(s);
}
const ARITH = new Set(['-', '*', '/', '%']);
const REL = new Set(['<', '>', '<=', '>=']);
const STRICT = { '==': '===', '!=': '!==' };
function genJS(n) {
  switch (n.type) {
    case 'Literal': return n.raw;
    case 'Identifier': return n.name;
    case 'MemberExpression': return n.computed ? `${genJS(n.object)}[${genJS(n.property)}]` : `${genJS(n.object)}.${n.property.name}`;
    case 'CallExpression':
      if (n.callee.type === 'MemberExpression' && n.callee.property.name === 'matches') {
        const re = n.arguments[0];
        if (n.arguments.length !== 1 || !re || !re.regex || re.regex.flags) throw new Error('rulesEngine: matches يقبل تعبيراً نمطياً حرفياً واحداً بلا خيارات');
        return `__match(${genJS(n.callee.object)}, ${re.raw})`;
      }
      return `${genJS(n.callee)}(${n.arguments.map(genJS).join(', ')})`;
    case 'ArrayExpression': return `[${n.elements.map(genJS).join(', ')}]`;
    case 'UnaryExpression': return n.operator === '-' ? `__num('-', 0, ${genJS(n.argument)})` : `(${n.operator}${genJS(n.argument)})`;
    case 'BinaryExpression':
      if (REL.has(n.operator)) {
        for (const s of [n.left, n.right]) if (s.type === 'Literal' && (typeof s.value === 'boolean' || s.value === null))
          throw new Error(`rulesEngine: مقارنة ${n.operator} مع ${s.raw} حرفياً — Google يرفض حفظ القواعد ("operand must be a number or string")`);
        return `__rel(${JSON.stringify(n.operator)}, ${genJS(n.left)}, ${genJS(n.right)})`;
      }
      if (n.operator === '+') return `__add(${genJS(n.left)}, ${genJS(n.right)})`;
      if (ARITH.has(n.operator)) return `__num(${JSON.stringify(n.operator)}, ${genJS(n.left)}, ${genJS(n.right)})`;
      return `(${genJS(n.left)} ${STRICT[n.operator] || n.operator} ${genJS(n.right)})`;
    case 'LogicalExpression': return `(${genJS(n.left)} ${n.operator} ${genJS(n.right)})`;
    case 'ConditionalExpression': return `(${genJS(n.test)} ? ${genJS(n.consequent)} : ${genJS(n.alternate)})`;
    default: throw new Error('rulesEngine: تركيب غير متوقع في قاعدة: ' + n.type);
  }
}
// 3.6أ (حزمة Google r6، 2026-12-09): parseExpressionAt يقرأ أطول تعبير من البداية ويتجاهل ما بعده — قاعدتان بقوس زائد في آخرهما
// مرّتا هنا كل الفحوص، والـEmulator رفض تحميل الملف كله ("missing ; before statement"). أي نص بعد نهاية التعبير خطأ هنا أيضاً
function parseWhole(js) {
  const ast = acorn.parseExpressionAt(js, 0, { ecmaVersion: 2020 });
  const rest = js.slice(ast.end);
  if (rest.trim()) throw new Error(`rulesEngine: نص بعد نهاية القاعدة (${JSON.stringify(rest.slice(0, 20))}) — Google يرفض تحميل ملف القواعد كله`);
  return ast;
}
function relToGoogle(js) {
  const ast = parseWhole(js);
  if (!/[<>=!+\-*\/%]/.test(js)) return js;
  return genJS(ast);
}

const compiled = new Map();
// استعلام فارغ (قراءة عادية) كما يراه Firebase
export const NO_QUERY = Object.freeze({ orderByKey: false, orderByValue: false, orderByPriority: false, orderByChild: null,
  startAt: null, endAt: null, equalTo: null, limitToFirst: null, limitToLast: null });
// حارس: مقارنة حدّ على query.* بلا فحص null قبلها تمرّ هنا (JS: null <= 10) وتُرفض في Firebase — نرفض القاعدة نفسها
function assertQueryGuards(expr) {
  // فحص النشر الحقيقي (3.3ج-5ب، 2026-11-25): خادم Firebase يرفض وقت التنفيذ كل مقارنة ترتيب على حدود الاستعلام — حتى
  // "query.endAt <= 99999999999999" (رقم ثابت) تُرفض، بينما "query.endAt != null" تُقبل. المحرّك هنا كان يقبلها (JS) فمرّت الفحوص
  // ورُفضت القراءة في الإنتاج: نرفض القاعدة نفسها هنا
  const rel = /query\.(startAt|endAt|equalTo)\s*(<=|>=|<|>)|(<=|>=|<|>)\s*query\.(startAt|endAt|equalTo)/;
  if (rel.test(expr)) throw new Error(`rulesEngine: مقارنة ترتيب على حدّ استعلام (${expr.match(rel)[0]}) — يرفضها خادم Firebase الحقيقي دائماً`);
  // Firebase يرفض حفظ القواعد إن قورن query.orderByChild بنصّ ليس مسار ابن صالحاً ("Invalid == expression: right operand must be
  // an ordering or string literal" — كشفه النشر الحقيقي لـ'.value'، 3.3ج-5ب): نرفضه هنا قبل أن يصل الكونسول
  const ob = /query\.orderByChild\s*={2,3}\s*'([^']*)'/g;
  let o;
  while ((o = ob.exec(expr))) {
    if (!o[1] || /^[.$]|[.#$\[\]]/.test(o[1])) throw new Error(`rulesEngine: query.orderByChild يُقارن بمسار غير صالح '${o[1]}' — Firebase يرفض حفظ القواعد`);
  }
  const re = /query\.(limitToFirst|limitToLast|startAt|endAt|equalTo)\s*(<=|>=|<|>)/g;
  let m;
  while ((m = re.exec(expr))) {
    if (!expr.includes(`query.${m[1]} != null`)) throw new Error(`rulesEngine: query.${m[1]} يُقارن بلا "query.${m[1]} != null" قبله`);
  }
}
function evalRule(expr, ctx, vars) {
  if (expr === true || expr === 'true') return true;
  if (expr === false || expr === 'false') return false;
  const names = Object.keys(vars);
  const key = names.join(',') + '|' + expr;
  let fn = compiled.get(key);
  if (!fn) {
    if (/query\./.test(expr)) assertQueryGuards(expr);
    fn = new Function('__match', '__rel', '__add', '__num', 'auth', 'now', 'root', 'data', 'newData', 'query', ...names, `"use strict"; return (${toJS(expr)});`);
    compiled.set(key, fn);
  }
  try { return fn(__match, __rel, __add, __num, ctx.auth, ctx.now, ctx.root, ctx.data, ctx.newData, ctx.query || NO_QUERY, ...names.map(n => vars[n])) === true; }
  catch { return false; }
}

/** مستويات القواعد من الجذر حتى المسار: [{ node, vars, ps }] — node=null حين لا توجد قواعد في هذا الفرع */
function walk(rules, ps) {
  const out = [];
  let node = rules && rules.rules !== undefined ? rules.rules : rules;
  const vars = {};
  out.push({ node, vars: {}, ps: [] });
  for (let i = 0; i < ps.length; i++) {
    let next = null;
    if (node && typeof node === 'object') {
      if (Object.prototype.hasOwnProperty.call(node, ps[i])) next = node[ps[i]];
      else {
        const w = Object.keys(node).find(k => k.startsWith('$'));
        if (w) { next = node[w]; vars[w] = ps[i]; }
      }
    }
    node = next;
    out.push({ node, vars: { ...vars }, ps: ps.slice(0, i + 1) });
  }
  return out;
}

const authOf = uid => (uid ? { uid, provider: 'custom', token: { sub: uid } } : null);

/** هل يقرأ هذا المستخدم هذا المسار؟ query: استعلام القراءة (3.3ج-5ب) بأسماء Firebase — انظر NO_QUERY */
export function canRead(rules, path, opts = {}) {
  const o = { ...opts, now: opts.now ?? Date.now() };
  const ok = canReadImpl(rules, path, o);
  if (REC) record({ k: 'r', rules, uid: o.uid ?? null, root: o.root ?? null, path, now: o.now, query: o.query ?? null, ok });
  return ok;
}
function canReadImpl(rules, path, { uid = null, root = null, now = Date.now(), query = null } = {}) {
  const ps = parts(path);
  if (ps[0] === '.info') return true;
  const ctxBase = { auth: authOf(uid), now, root: new RuleSnap(root, []), query: { ...NO_QUERY, ...(query || {}) } };
  for (const lvl of walk(rules, ps)) {
    const r = lvl.node && typeof lvl.node === 'object' ? lvl.node['.read'] : undefined;
    if (r !== undefined && evalRule(r, { ...ctxBase, data: new RuleSnap(root, lvl.ps), newData: null }, lvl.vars)) return true;
  }
  return false;
}

function validateUnder(rules, ps, newRoot, ctxBase, root) {
  // .validate على المسار المكتوب وما تحته (حيث توجد بيانات جديدة فقط)
  const check = (rnode, vars, curPs) => {
    if (!rnode || typeof rnode !== 'object') return true;
    const nd = new RuleSnap(newRoot, curPs);
    if (!nd.exists()) return true;
    if (rnode['.validate'] !== undefined &&
        !evalRule(rnode['.validate'], { ...ctxBase, data: new RuleSnap(root, curPs), newData: nd }, vars)) return false;
    const v = getAt(newRoot, curPs);
    if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) {
        let child = null; const cv = { ...vars };
        if (Object.prototype.hasOwnProperty.call(rnode, k)) child = rnode[k];
        else { const w = Object.keys(rnode).find(x => x.startsWith('$')); if (w) { child = rnode[w]; cv[w] = k; } }
        if (child && !check(child, cv, curPs.concat(k))) return false;
      }
    }
    return true;
  };
  const levels = walk(rules, ps);
  const last = levels[levels.length - 1];
  return check(last.node, last.vars, ps);
}

/**
 * هل تُقبل هذه الكتابة؟ writes: [[path, value], ...] — كتابة واحدة (set/remove) أو كتابة متعددة المسارات (update).
 * ترجع { ok: true, newRoot } أو { ok: false, path } — الذرّية: رفض أي مسار يرفض الكل.
 */
export function checkWrite(rules, writes, opts = {}) {
  // الوقت يُثبَّت قبل التقييم فيُسجَّل الوقت نفسه الذي قُيّم به
  const o = { ...opts, now: opts.now ?? Date.now() };
  const res = checkWriteImpl(rules, writes, o);
  if (REC) record({ k: 'w', rules, uid: o.uid ?? null, root: o.root ?? null, writes, now: o.now, ok: res.ok });
  return res;
}
function checkWriteImpl(rules, writes, { uid = null, root = null, now = Date.now() } = {}) {
  let newRoot = clone(root);
  for (const [p, v] of writes) newRoot = applyWrite(newRoot, p, v, now);
  const ctxBase = { auth: authOf(uid), now, root: new RuleSnap(root, []) };
  for (const [p] of writes) {
    const ps = parts(p);
    let granted = false;
    for (const lvl of walk(rules, ps)) {
      const w = lvl.node && typeof lvl.node === 'object' ? lvl.node['.write'] : undefined;
      if (w !== undefined && evalRule(w, { ...ctxBase, data: new RuleSnap(root, lvl.ps), newData: new RuleSnap(newRoot, lvl.ps) }, lvl.vars)) {
        granted = true; break;
      }
    }
    if (!granted) return { ok: false, path: ps.join('/') };
    if (!validateUnder(rules, ps, newRoot, ctxBase, root)) return { ok: false, path: ps.join('/'), validate: true };
    // .validate الآباء أيضاً (كـFirebase: "كل قواعد validate يجب أن تتحقق على كل مستويات الشجرة") — تُقيَّم على البيانات
    // الجديدة المدمجة لكل أب ما زالت له بيانات: تحديث status وحده يمرّ بـ.validate الرسالة نفسها
    const lv = walk(rules, ps);
    for (let i = 0; i < lv.length - 1; i++) {
      const node = lv[i].node;
      if (!node || typeof node !== 'object' || node['.validate'] === undefined) continue;
      const nd = new RuleSnap(newRoot, lv[i].ps);
      if (!nd.exists()) continue;
      if (!evalRule(node['.validate'], { ...ctxBase, data: new RuleSnap(root, lv[i].ps), newData: nd }, lv[i].vars)) {
        return { ok: false, path: lv[i].ps.join('/'), validate: true };
      }
    }
  }
  return { ok: true, newRoot };
}

export const PERMISSION_DENIED = () => Object.assign(new Error('PERMISSION_DENIED: Permission denied'), { code: 'PERMISSION_DENIED' });
