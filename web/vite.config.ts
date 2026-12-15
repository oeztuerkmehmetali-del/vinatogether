import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// COOP/COEP give crossOriginIsolated (SharedArrayBuffer for wasm-mt); strict default-deny CSP + Permissions-Policy harden P2P link sharing.
// Self-hosters using custom VITE_NOSTR_RELAYS or VITE_TURN_ENDPOINT can set VITE_CSP_CONNECT_SRC at build/preview time.
const DEFAULT_CONNECT = 'wss://vinatogether.192-52-42-129.sslip.io';
const turnOrigin = (() => {
  try {
    const raw = (process.env.VITE_TURN_ENDPOINT ?? '').trim();
    return raw.startsWith('https://') ? new URL(raw).origin : '';
  } catch { return ''; }
})();
const extraConnect = [process.env.VITE_CSP_CONNECT_SRC ?? DEFAULT_CONNECT, turnOrigin].map((s) => s.trim()).filter(Boolean).join(' ');
const metaConnect = extraConnect;
const commonHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Origin-Agent-Cluster': '?1',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), hid=(), serial=(), display-capture=(), screen-wake-lock=(self)',
};
const prodCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'${extraConnect ? ' ' + extraConnect : ''}; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`;
const metaCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'${metaConnect ? ' ' + metaConnect : ''}; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'`;
const devCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*${extraConnect ? ' ' + extraConnect : ''}; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`;

export default defineConfig({
  base: './',
  plugins: [{
    name: 'vt-csp-build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (ctx.server) return html;
        return html.replace(
          '<meta name="referrer" content="no-referrer" />',
          `<meta name="referrer" content="no-referrer" />\n  <meta http-equiv="Content-Security-Policy" content="${metaCsp}" />`,
        );
      },
    },
    closeBundle() {
      const hdrPath = path.resolve(import.meta.dirname, 'dist/_headers');
      if (fs.existsSync(hdrPath)) {
        const cur = fs.readFileSync(hdrPath, 'utf8');
        fs.writeFileSync(hdrPath, cur.replace(/Content-Security-Policy: .*/, `Content-Security-Policy: ${prodCsp}`));
      }
    },
  }],
  server: { headers: { ...commonHeaders, 'Content-Security-Policy': devCsp } },
  preview: { headers: { ...commonHeaders, 'Content-Security-Policy': prodCsp } },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  // Cap concurrent test workers so Wasm/WebCrypto tests do not starve on busy hosts or CI runners
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000, maxWorkers: 4 },
});
