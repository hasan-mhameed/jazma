// 3.3د: قراءة سياسة CSP من index.html، ومطابقة رابط بمصدر فيها — جزء من مواصفة CSP3 يكفي لما في سياستنا
// (يُستعمل في الفحص الثابت tests/ui/csp.mjs؛ والحَكَم الأخير هو المتصفح الحقيقي في tests/browser)
import fs from 'node:fs';

export function readCspFromHtml(html) {
  // كل وسم meta بأي ترتيب للخصائص وبأي علامات (مراجعة 3.3د)
  const metas = [];
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0], attr = (n) => { const x = new RegExp(`\\s${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return x ? (x[1] ?? x[2] ?? x[3]) : null; };
    if ((attr('http-equiv') || '').toLowerCase() === 'content-security-policy') metas.push({ policy: attr('content'), index: m.index });
  }
  return { count: metas.length, policy: metas[0] ? metas[0].policy : null, index: metas[0] ? metas[0].index : -1 };
}

export function parseCsp(policy) {
  const out = {};
  for (const part of String(policy || '').split(';')) {
    const toks = part.trim().split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    const name = toks[0].toLowerCase();
    if (!(name in out)) out[name] = toks.slice(1);   // المكرّر يُهمل (كالمتصفح)
  }
  return out;
}

// الاحتياط بين التوجيهات (CSP3): ما لا يُذكر يأخذ من الأعم
const FALLBACK = {
  'script-src': ['script-src', 'default-src'],
  'style-src': ['style-src', 'default-src'],
  'img-src': ['img-src', 'default-src'],
  'connect-src': ['connect-src', 'default-src'],
  'font-src': ['font-src', 'default-src'],
  'media-src': ['media-src', 'default-src'],
  'manifest-src': ['manifest-src', 'default-src'],
  'object-src': ['object-src', 'default-src'],
  'frame-src': ['frame-src', 'child-src', 'default-src'],
  'worker-src': ['worker-src', 'child-src', 'script-src', 'default-src'],
  'base-uri': ['base-uri'],
  'form-action': ['form-action'],
};
export function effectiveList(csp, directive) {
  for (const d of FALLBACK[directive] || [directive]) if (csp[d]) return { from: d, list: csp[d] };
  return { from: null, list: null };   // لا قيد
}

const DEFAULT_PORT = { http: '80', https: '443', ws: '80', wss: '443' };
// مطابقة جزء البروتوكول (CSP3 §6.7.2.8): المصدر A والرابط B
function schemeMatch(a, b) {
  if (a === b) return true;
  if (a === 'http' && b === 'https') return true;
  if (a === 'ws' && (b === 'wss' || b === 'http' || b === 'https')) return true;
  if (a === 'wss' && b === 'https') return true;
  return false;
}

export function matchesSource(expr, urlStr, selfOrigin) {
  const e = String(expr);
  let u; try { u = new URL(urlStr); } catch { return false; }
  const scheme = u.protocol.replace(/:$/, '');
  if (e === "'none'") return false;
  if (e === "'self'") {
    const s = new URL(selfOrigin);
    const ss = s.protocol.replace(/:$/, '');
    const port = (x, sc) => x.port || DEFAULT_PORT[sc] || '';
    if (u.hostname !== s.hostname) return false;
    if (ss === scheme && port(u, scheme) === port(s, ss)) return true;
    // CSP3: http→https وws/wss للمضيف نفسه بالمنفذ الافتراضي
    if (ss === 'http' && ['https', 'ws', 'wss'].includes(scheme) && (!u.port || u.port === s.port)) return true;
    if (ss === 'https' && scheme === 'wss' && port(u, scheme) === port(s, ss)) return true;
    return false;
  }
  if (e.startsWith("'")) return false;                       // كلمات مفتاحية أخرى ('unsafe-inline' ...) ليست مصادر روابط
  let m = /^([a-z][a-z0-9+.-]*):$/i.exec(e);                  // مصدر بروتوكول فقط: data: https:
  if (m) return schemeMatch(m[1].toLowerCase(), scheme);
  m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|\*\.[^/:]+|[^/:*]+)(?::(\d+|\*))?(\/.*)?$/i.exec(e);
  if (!m) return false;
  const [, es, eh, ep, epath] = m;
  if (es) { if (!schemeMatch(es.toLowerCase(), scheme)) return false; }
  else {
    const ss = new URL(selfOrigin).protocol.replace(/:$/, '');
    if (!schemeMatch(ss, scheme)) return false;
  }
  const host = u.hostname.toLowerCase(), h = eh.toLowerCase();
  if (h === '*') { /* أي مضيف */ }
  else if (h.startsWith('*.')) { if (!host.endsWith(h.slice(1))) return false; }   // *.x.com: النطاقات الفرعية فقط
  else if (host !== h) return false;
  if (ep !== '*') {
    const have = u.port || DEFAULT_PORT[scheme];
    const want = ep || DEFAULT_PORT[scheme];                  // بلا منفذ = المنفذ الافتراضي لبروتوكول الرابط
    if (have !== want) return false;
  }
  if (epath && epath !== '/') {
    const path = decodeURIComponent(u.pathname);
    if (epath.endsWith('/') ? !path.startsWith(epath) : path !== epath) return false;
  }
  return true;
}

export function allows(csp, directive, url, selfOrigin) {
  const { list } = effectiveList(csp, directive);
  if (!list) return true;
  return list.some(e => matchesSource(e, url, selfOrigin));
}

export const loadProjectCsp = (project) => {
  const html = fs.readFileSync(project + '/index.html', 'utf8');
  const r = readCspFromHtml(html);
  return { html, ...r, csp: parseCsp(r.policy) };
};
