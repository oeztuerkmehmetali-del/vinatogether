// Starts `vite preview`, loads it in headless Chrome, prints the app's crossOriginIsolated flag.
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';

const port = 4173;
const srv = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { stdio: 'ignore' });
const up = () => new Promise((ok) => net.connect(port, 'localhost').on('connect', function () { this.end(); ok(true); }).on('error', () => ok(false)));
try {
  for (let i = 0; i < 50 && !(await up()); i++) await new Promise((r) => setTimeout(r, 200));
  const dom = execFileSync('/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--virtual-time-budget=5000', '--dump-dom', `http://localhost:${port}/`], { encoding: 'utf8' });
  const m = /data-isolated="(\w+)"/.exec(dom);
  console.log('crossOriginIsolated =', m?.[1]);
  process.exitCode = m?.[1] === 'true' ? 0 : 1;
} finally { srv.kill(); }
