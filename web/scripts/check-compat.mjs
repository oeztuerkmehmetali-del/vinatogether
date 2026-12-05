// Docks BEN into 3PTB on every engine in several browser configurations (compat.html on the Vite dev server) and prints a matrix.
// usage: node scripts/check-compat.mjs [--only=chrome-gpu,firefox] [--timeout=300] [--query="b=webgl,wasm-st&both=0&t=60"] (extra page parameters)
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const only = arg('only')?.split(',');
const timeoutMs = (Number(arg('timeout')) || 300) * 1000;
const CHROME = '/usr/bin/google-chrome', FIREFOX = '/usr/bin/firefox';
const have = (p) => fs.existsSync(p);
const hasTaskset = have('/usr/bin/taskset');
const SOFT = ['--headless=new'];
const CONFIGS = [
  { name: 'chrome-gpu', bin: CHROME, flags: ['--headless=new', '--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan'] },
  { name: 'chrome-webgpu', bin: CHROME, flags: ['--headless=new', '--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan', '--enable-unsafe-webgpu'] },
  { name: 'chrome-software', bin: CHROME, flags: SOFT },
  { name: 'chrome-gpu-off', bin: CHROME, flags: ['--headless=new', '--disable-gpu'] },
  { name: 'chrome-1core', bin: CHROME, flags: SOFT, taskset: true, need: hasTaskset ? null : 'taskset not installed' },
  { name: 'firefox', bin: FIREFOX, flags: ['--headless', '--no-remote'], firefox: true },
  { name: 'no-isolation', bin: CHROME, flags: SOFT, proxy: true },
].filter((c) => !only || only.includes(c.name));

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'webdock-compat-'));
const cleanups = [];
let done = false;
const cleanup = () => { if (done) return; done = true; for (const f of cleanups.reverse()) { try { f(); } catch { /* best effort */ } } };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { cleanup(); process.exit(130); });
process.on('exit', cleanup);

const reports = new Map(), waiting = new Map();
const collector = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' };
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    res.writeHead(200, cors).end('ok');
    if (req.method !== 'POST') return;
    const id = new URL(req.url, 'http://x').searchParams.get('id');
    let rep; try { rep = JSON.parse(body); } catch { rep = { fatal: `unparsable report: ${body.slice(0, 200)}` }; }
    reports.set(id, rep); waiting.get(id)?.();
  });
});

/** Same-origin proxy to Vite that drops COOP/COEP, so crossOriginIsolated is false. */
const stripProxy = (target) => http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: target, path: req.url, method: req.method, headers: req.headers }, (r) => {
    const h = { ...r.headers }; delete h['cross-origin-opener-policy']; delete h['cross-origin-embedder-policy'];
    res.writeHead(r.statusCode, h); r.pipe(res);
  });
  up.on('error', () => res.destroy());
  req.pipe(up);
});

const listen = (srv, port) => new Promise((ok) => srv.listen(port, '127.0.0.1', ok));
const killTree = (p) => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* gone */ } };

async function runConfig(c, pagePort, cport) {
  // the snap Firefox cannot see /tmp: its profile must live under ~/snap/firefox/common
  const snap = path.join(os.homedir(), 'snap/firefox/common');
  const profile = fs.mkdtempSync(path.join(c.firefox && have(snap) ? snap : tmp, 'webdock-compat-profile-'));
  cleanups.push(() => { try { execFileSync('pkill', ['-9', '-f', profile]); } catch { /* none running */ } fs.rmSync(profile, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${pagePort}/compat.html?${arg("query") ?? ""}&id=${c.name}&report=${encodeURIComponent(`http://127.0.0.1:${cport}/?id=${c.name}`)}`;
  const args = c.firefox ? [...c.flags, '--profile', profile, url] : [...c.flags, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', url];
  const [cmd, a] = c.taskset ? ['taskset', ['-c', '0', c.bin, ...args]] : [c.bin, args];
  const p = spawn(cmd, a, { stdio: 'ignore', detached: true });
  let spawnErr; p.on('error', (e) => { spawnErr = e.message; waiting.get(c.name)?.(); });
  const t0 = Date.now();
  await new Promise((ok) => { waiting.set(c.name, ok); if (reports.has(c.name)) ok(); setTimeout(ok, timeoutMs); });
  killTree(p);
  try { execFileSync('pkill', ['-9', '-f', profile]); } catch { /* none left */ } // snap Firefox leaves its process group
  await sleep(500);
  fs.rmSync(profile, { recursive: true, force: true });
  return reports.get(c.name) ?? { fatal: spawnErr ?? `no report within ${(Date.now() - t0) / 1000} s` };
}

const fmt = (b) => (b ? (b.ok ? `ok ${b.secs}s ${b.best?.toFixed(2)}` : `FAIL ${b.secs}s`) : '-');
function row(name, r) {
  if (r.skipped) return [name, `SKIPPED: ${r.skipped}`];
  if (r.fatal && !r.env?.detectGpu) return [name, `NO REPORT: ${r.fatal}`];
  const bk = r.backends ?? {}, both = r.both;
  return [name, r.env.detectGpu?.backend, r.env.detectCpu?.backend, fmt(bk.webgpu), fmt(bk.webgl), fmt(bk['wasm-mt']), fmt(bk['wasm-st']),
    r.auto ? (r.auto.ok ? `${r.auto.backend}${r.auto.failed.length ? ` (after ${r.auto.failed.map((f) => f.backend).join(',')})` : ''}` : 'FAIL') : '-',
    both?.skipped ? 'n/a' : both ? (!both.ok ? 'FAILED' : both.overlap ? 'yes' : 'no') + ` ${Object.values(both.runs).map((x) => x.secs).join('/')}s` : '-', r.stallMs ?? '-', r.fatal ? `fatal: ${r.fatal}` : ''];
}

const results = {};
let code = 0;
try {
  const vitePort = await freePort(), cport = await freePort();
  await listen(collector, cport); cleanups.push(() => collector.close());
  const vite = spawn('npx', ['vite', '--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore', detached: true });
  cleanups.push(() => killTree(vite));
  for (let i = 0; i < 100 && !(await new Promise((ok) => net.connect(vitePort, '127.0.0.1').on('connect', function () { this.end(); ok(true); }).on('error', () => ok(false)))); i++) await sleep(200);
  const proxyPort = await freePort(), proxy = stripProxy(vitePort);
  await listen(proxy, proxyPort); cleanups.push(() => proxy.close());

  for (const c of CONFIGS) {
    const missing = c.need ?? (have(c.bin) ? null : `${c.bin} not found`);
    if (missing) { console.log(`skip ${c.name}: ${missing}`); results[c.name] = { skipped: missing }; continue; }
    console.log(`running ${c.name} ...`);
    results[c.name] = await runConfig(c, c.proxy ? proxyPort : vitePort, cport);
    const r = results[c.name];
    if (!r.env || r.fatal || !r.auto?.ok || (r.both && !r.both.skipped && !(r.both.ok && r.both.overlap))) code = 1;
  }
} catch (e) { console.error(e); code = 1; }
finally { cleanup(); }

const head = ['config', 'gpuDet', 'cpuDet', 'webgpu', 'webgl', 'wasm-mt', 'wasm-st', 'AUTO', 'BOTH', 'stallMs', 'note'];
const rows = [head, ...Object.entries(results).map(([n, r]) => row(n, r))];
const w = head.map((_, i) => Math.max(...rows.map((r) => String(r[i] ?? '').length)));
for (const r of rows) console.log(r.map((x, i) => String(x ?? '').padEnd(w[i])).join(' | ').trimEnd());
const out = path.join(tmp, 'compat-report.json');
fs.writeFileSync(out, JSON.stringify(results, null, 2));
console.log(`report: ${out}`);
process.exit(code);
