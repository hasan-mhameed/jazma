// بديل محلي للـEmulator (لفحص سكربت الإعادة فقط): الخادم الوهمي بمحرّكنا + نقاط الإدارة REST كما في الـEmulator
await import('../realsdk/prepare.mjs');
const { FakeRTDB } = await import('../realsdk/fakertdb.mjs');
const rtdb = new FakeRTDB({ rules: null }); rtdb.delay = 0;
await rtdb.listen(Number(process.argv[2] || 9000));
rtdb.srv.on('request', (req, res) => {
  let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    if (req.headers.authorization !== 'Bearer owner') { res.statusCode = 401; return res.end('{"error":"auth"}'); }
    if (req.method === 'PUT' && u.pathname === '/.settings/rules.json') { rtdb.rules = JSON.parse(body); return res.end('{"status":"ok"}'); }
    if (req.method === 'PUT' && u.pathname.endsWith('.json')) {
      const p = u.pathname.slice(1, -5).replace(/^\.?$/, '');
      if (!p) rtdb.root = JSON.parse(body); else rtdb.setAt(p, JSON.parse(body));
      return res.end(body);
    }
    res.statusCode = 404; res.end('{}');
  });
});
console.log('standin on', rtdb.port);
