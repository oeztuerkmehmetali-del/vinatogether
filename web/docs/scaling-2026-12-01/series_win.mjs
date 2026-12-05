// Device series: one Chrome per real machine shares one run on the public site, each with its own real cores.
// usage: [REMOTE=home,nikon,bwcloud-tools] [PRESET=quick|normal] [HOLD_PHONE=1] LIB=/path/lib.sdf MAXS=2400 node series_win.mjs [url]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
const URL_ = process.argv[2] ?? 'https://192-52-42-129.sslip.io/';
const N = 1, HC = Number(process.env.HC) || 0, MAXS = Number(process.env.MAXS) || 1800;
const REMOTES = (process.env.REMOTE || '').split(',').filter(Boolean);
const HOLD_PHONE = process.env.HOLD_PHONE === '1';
const LIB = process.env.LIB || '/home/mehmet/projects/webdock/docs/scaling-2026-12-01/zinc300.sdf';
const PORT_BASE = 9500 + ((process.pid % 200) * 2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (u) => new Promise((res, rej) => { const q = http.request(u, { method: 'PUT' }, (r) => { let b = ''; r.on('data', (d) => b += d); r.on('end', () => res(JSON.parse(b))); }); q.on('error', rej); q.end(); });
const procs = [], profs = [], browsers = [], exc = [];

async function browser(port, tag, rhost, threads = HC) {
  const stamp = `${port}_${Date.now()}`;
  const isHeadlessLinuxNoGpu = Boolean(rhost && rhost !== 'home');
  if (rhost) {
    const cmd = rhost === 'home'
      ? `"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --remote-debugging-port=${port} '--user-data-dir=C:\\temp\\pl_prof_${stamp}' --no-first-run about:blank`
      : `~/chrome-linux64/chrome --no-sandbox --headless=new --disable-webgl --password-store=basic --remote-debugging-port=${port} --user-data-dir=/tmp/pl_prof_${stamp} --no-first-run about:blank`;
    procs.push(spawn('ssh', ['-tt', '-o', 'BatchMode=yes', '-L', `${port}:127.0.0.1:${port}`, rhost, cmd], { stdio: 'ignore' }));
  } else {
    const prof = fs.mkdtempSync('/tmp/pl_prof_');
    profs.push(prof);
    procs.push(spawn('/usr/bin/google-chrome', ['--headless=new', '--use-angle=vulkan', '--enable-features=Vulkan', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' }));
  }
  let t;
  for (let i = 0; i < 300; i++) {
    try { t = await put(`http://127.0.0.1:${port}/json/new?about:blank`); break; } catch { await sleep(200); }
  }
  if (!t) throw new Error(tag + ' debug port ' + port + ' never answered');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.onopen = r);
  let id = 0;
  const pend = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') exc.push(tag + ' ' + JSON.stringify(d.params.exceptionDetails).slice(0, 300));
    if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send('Page.enable'); await send('DOM.enable'); await send('Runtime.enable');
  // Mask software SwiftShader GPU on headless Linux remotes so they run pure multi-core SIMD128 Wasm-MT
  if (process.env.MASKGPU || isHeadlessLinuxNoGpu) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype,'gpu',{get:()=>undefined,configurable:true});for(const C of [HTMLCanvasElement,self.OffscreenCanvas]){if(!C)continue;const g=C.prototype.getContext;C.prototype.getContext=function(k,...a){return k==='webgl2'||k==='webgl'?null:g.call(this,k,...a)}}` });
  }
  if (threads) await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype,'hardwareConcurrency',{get:()=>${threads},configurable:true});` });
  if (process.env.RELAY) await send('Page.addScriptToEvaluateOnNewDocument', { source: `{const P=RTCPeerConnection;window.RTCPeerConnection=function(c={},...a){return new P({...c,iceTransportPolicy:'relay'},...a)};window.RTCPeerConnection.prototype=P.prototype}` });
  const setFile = async (sel, path) => { const root = (await send('DOM.getDocument')).result.root; const n = (await send('DOM.querySelector', { nodeId: root.nodeId, selector: sel })).result.nodeId; await send('DOM.setFileInputFiles', { nodeId: n, files: [path] }); await ev(`document.querySelector('${sel}').dispatchEvent(new Event('change',{bubbles:true}))`); };
  const waitFor = async (e, ms = 180000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return; await sleep(500); } throw new Error(tag + ' timeout ' + e); };
  const close = () => Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]).then(() => { try { ws.close(); } catch {} });
  const b = { tag, send, ev, setFile, waitFor, close };
  browsers.push(b);
  return b;
}

const txt = (x, i) => x.ev(`document.getElementById('${i}')?.textContent ?? ''`);
const tally = (x) => x.ev(`(()=>{const dev={},bad={},by={};let ok=0,cs=0;document.querySelectorAll('#results tbody tr').forEach(r=>{const s=r.children[6].textContent;if(/modes/.test(s)){ok++;const d=r.children[3].textContent,t=parseFloat(r.children[4].textContent)||0;dev[d]=(dev[d]||0)+1;cs+=t;by[d]=by[d]||[0,0];by[d][0]++;by[d][1]=Math.round((by[d][1]+t)*10)/10}else{const k=s.slice(0,50);bad[k]=(bad[k]||0)+1}});return JSON.stringify({rows:document.querySelectorAll('#results tbody tr').length,docked:ok,computers:Object.keys(dev).length,perComputer:Object.values(dev).sort((a,b)=>b-a),computeS:Math.round(cs),byDevice:by,notDocked:bad})})()`);

try {
  const H = await browser(PORT_BASE, 'HOST');
  await H.send('Page.navigate', { url: URL_ }); await sleep(3000);
  if (process.env.PRESET) await H.ev(`document.querySelector('[data-preset="${process.env.PRESET}"]').click()`);
  await H.setFile('#rec', '/home/mehmet/projects/webdock/samples/3PTB.pdb'); await H.setFile('#lig', LIB);
  await H.waitFor(`!document.getElementById('fpocket').disabled`); await H.ev(`document.getElementById('fpocket').click()`);
  await H.waitFor(`document.querySelectorAll('#pockets li').length>0`); await H.ev(`document.querySelector('#pockets li').click()`); await sleep(500);
  await H.waitFor(`!document.getElementById('prep').disabled`); const tp = Date.now(); await H.ev(`document.getElementById('prep').click()`);
  await H.waitFor(`!document.getElementById('run').disabled`, 1800000);
  console.log('PREPARED', ((Date.now() - tp) / 1000).toFixed(0) + ' s', await txt(H, 'qc'));
  await H.ev(`document.getElementById('share').click()`); await H.waitFor(`!document.getElementById('sharelink').hidden`, 60000);
  const link = await H.ev(`document.getElementById('sharelink').value`);
  console.log('SHARE_LINK', link);
  const J = [];
  for (let i = 1; i < N; i++) { const b = await browser(PORT_BASE + i, 'J' + i); await b.send('Page.navigate', { url: link }); J.push(b); await sleep(1500); }
  for (let i = 0; i < REMOTES.length; i++) { const b = await browser(PORT_BASE + 20 + i, REMOTES[i], REMOTES[i]); await b.send('Page.navigate', { url: link }); J.push(b); await sleep(1500); }
  const expectedPeers = J.length + (HOLD_PHONE ? 1 : 0);
  if (expectedPeers > 0) {
    await H.waitFor(`parseInt(document.getElementById('sharemsg')?.textContent || '0', 10) >= ${expectedPeers}`, HOLD_PHONE ? 1800000 : 90000).catch(() => {});
  }
  await sleep(HOLD_PHONE ? 8000 : 12000);
  console.log('JOINED host:', await txt(H, 'sharemsg'));
  const jm = await Promise.all(J.map((b) => txt(b, 'sharemsg'))); const jc = {}; jm.forEach((m) => { const k = m.slice(0, 90); jc[k] = (jc[k] || 0) + 1; });
  console.log('JOINED joiners:', JSON.stringify(jc));
  const ready = await Promise.all(J.map((b) => b.waitFor(`!document.getElementById('run').disabled`, 180000).then(() => true, () => false)));
  console.log('GUESTS-READY', ready.filter(Boolean).length, 'of', J.length, '| button:', J[0] ? await txt(J[0], 'run') : '');
  for (const b of [H, ...J]) console.log('DEVICE', b.tag, '|', await txt(b, 'qc'), '| preset', await b.ev(`document.getElementById('preset').value`));
  const t0 = Date.now(); let stage = '';
  for (const b of [H, ...J]) if (!(await b.ev(`document.getElementById('run').disabled`))) await b.ev(`document.getElementById('run').click()`);
  while (Date.now() - t0 < MAXS * 1000) { stage = await txt(H, 'stage'); if (/Done|finished/i.test(stage + await txt(H, 'run'))) break; await sleep(2000); }
  console.log('END', ((Date.now() - t0) / 1000).toFixed(0) + ' s', '|', stage, '|', await txt(H, 'sharemsg'));
  await H.waitFor(`/finished:/.test(document.getElementById('runtime').textContent)`, 180000).catch(() => {});
  console.log('SETTLED', ((Date.now() - t0) / 1000).toFixed(0) + ' s');
  console.log('HOST', await tally(H));
  const jt = await Promise.all(J.map((b) => tally(b))); const dj = {}; jt.forEach((s) => { const o = JSON.parse(s ?? '{}'); const k = `rows=${o.rows} docked=${o.docked}`; dj[k] = (dj[k] || 0) + 1; });
  console.log('OWN', J.map((b, i) => `${b.tag}=${JSON.stringify(JSON.parse(jt[i] ?? '{}').byDevice?.['this computer'] ?? null)}`).join(' '));
  console.log('JOINER-VIEWS', JSON.stringify(dj));
  console.log('RUNTIME', (await txt(H, 'runtime')).slice(0, 300));
  console.log('EXC', exc.length, exc.slice(0, 3).join(' || '));
} catch (e) {
  console.log('FAIL', String(e).slice(0, 300));
  console.log('EXC', exc.length, exc.slice(0, 3).join(' || '));
} finally {
  await Promise.all(browsers.map((b) => b.close()));
  await sleep(800);
  procs.forEach((p) => p.kill());
  profs.forEach((p) => fs.rmSync(p, { recursive: true, force: true }));
  await Promise.all(REMOTES.filter((h) => h !== 'home').map((h) => new Promise((r) => spawn('ssh', [h, 'ps -eo pid,args | awk "/pl_prof_/ && !/awk/ {print \\$1}" | xargs -r kill -9; rm -rf /tmp/pl_prof_*'], { stdio: 'ignore' }).on('exit', r))));
  process.exit(0);
}
