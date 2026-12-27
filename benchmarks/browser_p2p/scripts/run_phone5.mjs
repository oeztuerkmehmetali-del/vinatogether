// Paper target: Figure 4A–B, Section 2.6 & Extended Methods E4 (live 1->5 device WebRTC scaling on PDB 3PTB).
// 5-device live browser session harness: Host + optional SSH remotes (REMOTE="host1,host2,...") connect and wait for an interactive peer (e.g. smartphone).
// Fires all desktop/server browsers when the interactive peer sends its first WebRTC claim (or when /tmp/go_phone5_<preset> is created).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';

const PRESET = process.env.PRESET || 'quick';
const URL_ = process.argv[2] ?? 'https://vinatogether.192-52-42-129.sslip.io/';
const REMOTES = (process.env.REMOTE || '').split(',').filter(Boolean);
const REC = process.env.REC || new URL('../inputs/3PTB.pdb', import.meta.url).pathname;
const LIB = process.env.LIB || new URL('../inputs/zinc300.sdf', import.meta.url).pathname;
const OUT_SCORES = process.env.OUT_SCORES || new URL(`../results/scores300_${PRESET}_5.json`, import.meta.url).pathname;
const STATE_FILE = `/tmp/phone5_${PRESET}_state.json`;
const GO_FLAG = `/tmp/go_phone5_${PRESET}`;
try { fs.unlinkSync(GO_FLAG); } catch {}

const PORT_BASE = Number(process.env.PORT_BASE) || (9600 + (PRESET === 'normal' ? 40 : 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const put = (u) => new Promise((res, rej) => { const q = http.request(u, { method: 'PUT' }, (r) => { let b = ''; r.on('data', (d) => b += d); r.on('end', () => res(JSON.parse(b))); }); q.on('error', rej); q.end(); });
const procs = [], profs = [], browsers = [], exc = [];

const WIN_REMOTE = process.env.WIN_REMOTE || '';

async function browser(port, tag, rhost) {
  const stamp = `${port}_${Date.now()}`;
  const isHeadlessLinuxNoGpu = Boolean(rhost && rhost !== WIN_REMOTE);
  if (rhost) {
    const cmd = rhost === WIN_REMOTE
      ? `"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --remote-debugging-port=${port} '--user-data-dir=C:\\temp\\pl_prof_${stamp}' --no-first-run about:blank`
      : `google-chrome --no-sandbox --headless=new --disable-webgl --password-store=basic --remote-debugging-port=${port} --user-data-dir=/tmp/pl_prof_${stamp} --no-first-run about:blank`;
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
  if (isHeadlessLinuxNoGpu) {
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(Navigator.prototype,'gpu',{get:()=>undefined,configurable:true});for(const C of [HTMLCanvasElement,self.OffscreenCanvas]){if(!C)continue;const g=C.prototype.getContext;C.prototype.getContext=function(k,...a){return k==='webgl2'||k==='webgl'?null:g.call(this,k,...a)}}` });
  }
  if (tag === 'HOST') {
    // Watch inbound WebRTC data channel messages so we detect the instant the 5th peer (phone) claims a ligand or delivers a pose!
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__phoneStarted = false;
      const origPC = window.RTCPeerConnection;
      if (origPC) {
        window.RTCPeerConnection = function(...args) {
          const pc = new origPC(...args);
          pc.addEventListener('datachannel', (ev) => {
            ev.channel.addEventListener('message', (mev) => {
              try {
                const s = typeof mev.data === 'string' ? mev.data : new TextDecoder().decode(mev.data);
                if (s.includes('"claim"') || s.includes('"done"')) window.__phoneStarted = true;
              } catch {}
            });
          });
          return pc;
        };
        window.RTCPeerConnection.prototype = origPC.prototype;
      }
    ` });
  }
  const setFile = async (sel, path) => { const root = (await send('DOM.getDocument')).result.root; const n = (await send('DOM.querySelector', { nodeId: root.nodeId, selector: sel })).result.nodeId; await send('DOM.setFileInputFiles', { nodeId: n, files: [path] }); await ev(`document.querySelector('${sel}').dispatchEvent(new Event('change',{bubbles:true}))`); };
  const waitFor = async (e, ms = 180000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(e)) return; await sleep(500); } throw new Error(tag + ' timeout ' + e); };
  const close = () => Promise.race([send('Browser.close').catch(() => {}), sleep(1500)]).then(() => { try { ws.close(); } catch {} });
  const b = { tag, send, ev, setFile, waitFor, close };
  browsers.push(b);
  return b;
}

const txt = (x, i) => x.ev(`document.getElementById('${i}')?.textContent ?? ''`);
const tally = (x) => x.ev(`(()=>{const dev={},bad={},by={},rowsOut=[];let ok=0,cs=0;document.querySelectorAll('#results tbody tr').forEach(r=>{const name=r.children[1]?.textContent||'',sel=r.children[2]?.querySelector('select'),rawAff=(sel?.selectedOptions?.[0]?.textContent||r.children[2]?.textContent||'').replace(/\\u2212/g,'-'),mAff=rawAff.match(/-?\\d+(?:\\.\\d+)?(?:\\s*$|(?=\\s))/),affM=rawAff.match(/mode\\s+\\d+:\\s*(-?\\d+(?:\\.\\d+)?)/i),aff=affM?parseFloat(affM[1]):(mAff?parseFloat(mAff[0]):null),d=r.children[3]?.textContent||'',t=parseFloat(r.children[4]?.textContent)||0,s=r.children[6]?.textContent||'';if(/modes/.test(s)){ok++;dev[d]=(dev[d]||0)+1;cs+=t;by[d]=by[d]||[0,0];by[d][0]++;by[d][1]=Math.round((by[d][1]+t)*10)/10;rowsOut.push([name,aff,d,t,s])}else{const k=s.slice(0,50);bad[k]=(bad[k]||0)+1}});return JSON.stringify({rows:document.querySelectorAll('#results tbody tr').length,docked:ok,computers:Object.keys(dev).length,perComputer:Object.values(dev).sort((a,b)=>b-a),computeS:Math.round(cs),byDevice:by,notDocked:bad,table:rowsOut})})()`);

try {
  const H = await browser(PORT_BASE, 'HOST');
  await H.send('Page.navigate', { url: URL_ }); await sleep(3000);
  await H.ev(`document.querySelector('[data-preset="${PRESET}"]').click()`);
  await H.setFile('#rec', REC); await H.setFile('#lig', LIB);
  await H.waitFor(`!document.getElementById('fpocket').disabled`); await H.ev(`document.getElementById('fpocket').click()`);
  await H.waitFor(`document.querySelectorAll('#pockets li').length>0`); await H.ev(`document.querySelector('#pockets li').click()`); await sleep(500);
  await H.waitFor(`!document.getElementById('prep').disabled`); const tp = Date.now(); await H.ev(`document.getElementById('prep').click()`);
  await H.waitFor(`!document.getElementById('run').disabled`, 600000);
  console.log('PREPARED', ((Date.now() - tp) / 1000).toFixed(0) + ' s', await txt(H, 'qc'));
  await H.ev(`document.getElementById('share').click()`); await H.waitFor(`!document.getElementById('sharelink').hidden`, 60000);
  const link = await H.ev(`document.getElementById('sharelink').value`);
  const qrSrc = await H.ev(`document.getElementById('qrimg')?.src ?? ''`);

  const J = [];
  for (let i = 0; i < REMOTES.length; i++) {
    const b = await browser(PORT_BASE + 20 + i, REMOTES[i], REMOTES[i]);
    await b.send('Page.navigate', { url: link });
    await b.waitFor(`!!document.getElementById('join-confirm') && !document.getElementById('joinconsent')?.hidden`, 30000);
    await b.ev(`document.getElementById('join-confirm').click()`);
    J.push(b);
    await sleep(1500);
  }
  await H.waitFor(`parseInt(document.getElementById('sharemsg')?.textContent || '0', 10) >= ${J.length}`, 90000);
  await Promise.all(J.map((b) => b.waitFor(`!document.getElementById('run').disabled`, 180000)));

  // Write live link + QR HTML page so the user can scan from screen OR tap the URL!
  const htmlPath = `/tmp/phone5_${PRESET}_qr.html`;
  fs.writeFileSync(htmlPath, `<!doctype html><html><head><meta charset="utf-8"><title>Join VinaTogether 5-Device (${PRESET.toUpperCase()})</title>
  <style>body{font-family:system-ui,sans-serif;max-width:620px;margin:40px auto;text-align:center;background:#fafafa;color:#111}
  .card{background:#fff;border:2px solid #0072B2;border-radius:14px;padding:28px;box-shadow:0 8px 24px rgba(0,0,0,.08)}
  img{width:280px;height:280px;image-rendering:pixelated;margin:12px auto;display:block}
  code{display:block;word-break:break-all;background:#f2f4f7;padding:10px;border-radius:8px;font-size:13px;margin-top:12px}
  .badge{display:inline-block;background:#0072B2;color:#fff;padding:4px 12px;border-radius:99px;font-weight:700;font-size:14px}</style></head>
  <body><div class="card"><div class="badge">5-DEVICE TEST — ${PRESET === 'quick' ? 'RUN 1 OF 2: QUICK MODE' : 'RUN 2 OF 2: STANDARD MODE'}</div>
  <h2>Scan on your phone &amp; tap "Dock for the shared run"</h2>
  <p>Laptop + Home PC + Workstation + Cloud VM (4 computers) are connected and waiting.<br>The instant you tap <b>Dock for the shared run</b> on your phone, all 5 devices start together!</p>
  <img src="${qrSrc}" alt="QR Code">
  <a href="${link}"><code>${link}</code></a></div></body></html>`);
  fs.writeFileSync(STATE_FILE, JSON.stringify({ preset: PRESET, link, htmlPath, readyAt: new Date().toISOString() }, null, 2));
  console.log('READY_FOR_PHONE', link);

  // Wait until 4th remote peer (phone -> total peers >= 4) connects AND either phone sends first claim/done OR GO_FLAG exists OR 8s after phone button ready
  const waitStart = Date.now();
  let phoneJoinedAt = 0;
  let started = false;
  while (Date.now() - waitStart < 3600000) {
    const peersN = await H.ev(`parseInt(document.getElementById('sharemsg')?.textContent || '0', 10) || 0`);
    const claimed = await H.ev(`Boolean(window.__phoneStarted) || Array.from(document.querySelectorAll('#results tbody tr')).some(r => /modes|docking/i.test(r.children[6]?.textContent || ''))`);
    if (peersN >= J.length + 1 && !phoneJoinedAt) {
      phoneJoinedAt = Date.now();
      console.log('PHONE_CONNECTED', await txt(H, 'sharemsg'));
    }
    if ((peersN >= J.length + 1 && claimed) || fs.existsSync(GO_FLAG)) {
      console.log('START_TRIGGERED', claimed ? 'by_phone_claim' : 'by_go_flag');
      started = true;
      break;
    }
    await sleep(300);
  }
  if (!started) throw new Error('Timed out waiting for phone without starting');

  const t0 = Date.now();
  let stage = '';
  for (const b of [H, ...J]) if (!(await b.ev(`document.getElementById('run').disabled`))) await b.ev(`document.getElementById('run').click()`);
  while (Date.now() - t0 < 2400 * 1000) {
    stage = await txt(H, 'stage');
    if (/Done|finished/i.test(stage + await txt(H, 'run'))) break;
    await sleep(1000);
  }
  console.log('END', ((Date.now() - t0) / 1000).toFixed(0) + ' s', '|', stage, '|', await txt(H, 'sharemsg'));
  await H.waitFor(`/finished:/.test(document.getElementById('runtime').textContent)`, 180000).catch(() => {});
  const settledS = Math.round((Date.now() - t0) / 1000);
  console.log('SETTLED', settledS + ' s');
  const hostJson = JSON.parse(await tally(H));
  const jt = await Promise.all(J.map((b) => tally(b)));
  const ownMap = {};
  J.forEach((b, i) => { ownMap[b.tag] = JSON.parse(jt[i] ?? '{}').byDevice?.['this computer'] ?? null; });
  fs.writeFileSync(OUT_SCORES, JSON.stringify({ preset: PRESET, settledS, byDevice: hostJson.byDevice, own: ownMap, docked: hostJson.docked, notDocked: hostJson.notDocked, runtime: await txt(H, 'runtime'), table: hostJson.table }, null, 2));
  const { table: _omit, ...summary } = hostJson;
  console.log('HOST', JSON.stringify(summary));
  console.log('OWN', Object.entries(ownMap).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' '));
  console.log('RUNTIME', (await txt(H, 'runtime')).slice(0, 300));
  console.log('EXC', exc.length, exc.slice(0, 3).join(' || '));
} catch (e) {
  console.log('FAIL', String(e).slice(0, 300));
} finally {
  await Promise.all(browsers.map((b) => b.close()));
  await sleep(800);
  procs.forEach((p) => p.kill());
  profs.forEach((p) => fs.rmSync(p, { recursive: true, force: true }));
  await Promise.all(REMOTES.filter((h) => h !== 'home').map((h) => new Promise((r) => spawn('ssh', [h, 'ps -eo pid,args | awk "/pl_prof_/ && !/awk/ {print \\$1}" | xargs -r kill -9; rm -rf /tmp/pl_prof_*'], { stdio: 'ignore' }).on('exit', r))));
  process.exit(0);
}
