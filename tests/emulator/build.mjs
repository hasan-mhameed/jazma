// 3.3هـ: يبني حزمة الفحص على محرّك Google الرسمي (Firebase Emulator) — تُشغَّل على جهاز المستخدم (بيئة Claude لا تنزّل الـEmulator).
//  1) يشغّل كل طبقات الفحص (ui، realsdk بالترتيبين، browser، sim) ومحرّك القواعد يسجّل كل سؤال يُسأل له (JAZAM_RULES_RECORD)؛
//  2) يدمج ويزيل المكرّر، ويحوّل ما يساوي now إلى وقت الخادم، ويعلّم حالات الحدّ، ويضيف فحوص الدلالة (precompute.mjs)؛
//  3) يجمع الحزمة: dist/jazam-emulator-kit/ (القواعد الحالية + الحالات + replay.mjs + run.cmd) ← zip.
// يُعاد بعد أي تغيير في القواعد (قرار 3.3هـ). التشغيل: node tests/emulator/build.mjs [--quick] [--check]
//   --check: يعيد الحالات محلياً على بديل الـEmulator (standin.mjs: الخادم الوهمي بمحرّكنا) — يفحص السكربت نفسه لا Google
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TESTS = path.resolve(HERE, '..');
const PROJECT = process.env.JAZAM_DIR || path.resolve(TESTS, '..');
const QUICK = process.argv.includes('--quick'), CHECK = process.argv.includes('--check');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'jazam-emu-'));
const DIST = path.join(HERE, 'dist', 'jazam-emulator-kit');

function run(label, cmd, args, cwd, extraEnv = {}) {
  const rec = path.join(WORK, `rec_${label}.jsonl`);
  process.stdout.write(`• ${label} … `);
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...extraEnv, JAZAM_RULES_RECORD: rec, JAZAM_RULES_SRC: label }, encoding: 'utf8', maxBuffer: 1 << 28 });
  const lines = fs.existsSync(rec) ? fs.readFileSync(rec, 'utf8').split('\n').filter(Boolean).length : 0;
  console.log(r.status === 0 ? `✅ ${lines} سؤالاً` : `❌ (exit ${r.status}) — ${lines} سؤالاً`);
  if (r.status !== 0) {
    // اسم الفحص الفاشل أولاً (كان الذيل وحده يُطبع — 2000 حرف قد لا تصل سطر ❌ نفسه)
    const failed = (r.stdout || '').split('\n').filter((l) => l.includes('❌'));
    console.log('الفحوص الفاشلة:\n' + (failed.join('\n') || '(لا سطر ❌ — انظر الذيل)'));
    console.log((r.stdout || '').slice(-2000), (r.stderr || '').slice(-2000)); process.exit(1);
  }
}
console.log('1) تسجيل أسئلة محرّك القواعد من كل الطبقات');
run('ui', 'node', ['--experimental-vm-modules', '--no-warnings', 'run.mjs'], path.join(TESTS, 'ui'));
run('realsdk', 'node', ['run.mjs'], path.join(TESTS, 'realsdk'));
if (!QUICK) run('realsdk-hash', 'node', ['run.mjs'], path.join(TESTS, 'realsdk'), { JAZAM_RTDB_ORDER: 'hash-first' });
if (!QUICK) run('browser', 'node', ['run.mjs'], path.join(TESTS, 'browser'));
run('sim', 'node', ['--experimental-vm-modules', '--no-warnings', 'run-all.mjs', QUICK ? '5' : '20'], path.join(TESTS, 'sim'));

console.log('2) دمج وإزالة المكرّر');
const rules = {}, cases = new Map();
for (const f of fs.readdirSync(WORK).filter((x) => x.startsWith('rec_'))) {
  for (const line of fs.readFileSync(path.join(WORK, f), 'utf8').split('\n')) {
    if (!line) continue;
    const o = JSON.parse(line);
    if (o.k === 'rules') { rules[o.id] = o.rules; continue; }
    const src = o.src; delete o.src;
    const key = crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex');
    const c = cases.get(key);
    if (!c) cases.set(key, { ...o, src: [src] }); else if (!c.src.includes(src)) c.src.push(src);
  }
}
const merged = path.join(WORK, 'cases_all.json');
fs.writeFileSync(merged, JSON.stringify({ rules, cases: [...cases.values()] }));
console.log(`   ${cases.size} سؤالاً فريداً، ${Object.keys(rules).length} نسخ قواعد`);

console.log('3) التحضير وفحوص الدلالة');
fs.rmSync(DIST, { recursive: true, force: true }); fs.mkdirSync(DIST, { recursive: true });
const pc = spawnSync('node', [path.join(HERE, 'precompute.mjs'), path.join(TESTS, 'shared', 'rulesEngine.mjs'), merged, path.join(DIST, 'cases.json.gz')], { encoding: 'utf8' });
if (pc.status !== 0) { console.log(pc.stdout, pc.stderr); process.exit(1); }
const stats = JSON.parse(pc.stdout.trim().split('\n').pop().split(' roots ')[0]);
if (process.env.EMU_VERBOSE) console.log(pc.stdout);
if (stats.shiftBroken || stats.svChanged) { console.log('❌ التحويل غيّر جواب محرّكنا — لا تُشحن الحزمة', stats); process.exit(1); }
console.log('   ' + pc.stdout.trim().split('\n').pop());

console.log('4) الحزمة');
for (const f of ['replay.mjs', 'shift.mjs']) fs.copyFileSync(path.join(HERE, 'kit', f), path.join(DIST, f));
for (const f of fs.readdirSync(path.join(HERE, 'kit-template'))) fs.copyFileSync(path.join(HERE, 'kit-template', f), path.join(DIST, f));
fs.copyFileSync(path.join(PROJECT, 'database.rules.json'), path.join(DIST, 'database.rules.json'));
const rulesHash = crypto.createHash('sha1').update(fs.readFileSync(path.join(PROJECT, 'database.rules.json'))).digest('hex').slice(0, 12);
fs.writeFileSync(path.join(DIST, 'kit-info.json'), JSON.stringify({ made: new Date().toISOString(), rulesSha1: rulesHash, cases: stats.total, boundary: stats.boundary }, null, 1));
console.log(`   ${DIST}`);

if (CHECK) {
  console.log('5) فحص السكربت محلياً على بديل الـEmulator (محرّكنا خلف بروتوكول Firebase الحقيقي)');
  const port = 9123;
  const sv = spawn('node', [path.join(HERE, 'standin.mjs'), String(port)], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1500));
  const nm = path.join(DIST, 'node_modules');
  fs.symlinkSync(path.join(TESTS, 'realsdk', 'node_modules'), nm, 'dir');   // firebase 10.12.0 من حزمة الفحص
  const out = path.join(WORK, 'local-results.json');
  const rp = spawnSync('node', ['replay.mjs'], { cwd: DIST, env: { ...process.env, FIREBASE_DATABASE_EMULATOR_HOST: `127.0.0.1:${port}`, EMU_OUT: out }, encoding: 'utf8' });
  sv.kill(); fs.rmSync(nm, { force: true });
  console.log(rp.stdout.trim().split('\n').slice(-4).join('\n'));
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  if (res.counts.mismatch || res.counts.error || res.counts.rulesRejected) { console.log('❌ السكربت لا يطابق محرّكنا على البديل المحلي', res.counts); process.exit(1); }
}
fs.rmSync(WORK, { recursive: true, force: true });
console.log('✅ جاهزة');
