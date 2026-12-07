import { defineConfig } from 'vitest/config';

// COOP/COEP give crossOriginIsolated (SharedArrayBuffer for wasm-mt); strict default-deny CSP + Permissions-Policy harden P2P link sharing.
// Self-hosters using custom VITE_NOSTR_RELAYS or VITE_TURN_ENDPOINT can set VITE_CSP_CONNECT_SRC at build/preview time.
const extraConnect = (process.env.VITE_CSP_CONNECT_SRC ?? 'wss://vinatogether.192-52-42-129.sslip.io').trim();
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
const devCsp = `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*${extraConnect ? ' ' + extraConnect : ''}; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`;

export default defineConfig({
  base: './',
  server: { headers: { ...commonHeaders, 'Content-Security-Policy': devCsp } },
  preview: { headers: { ...commonHeaders, 'Content-Security-Policy': prodCsp }, allowedHosts: ['.ts.net'] },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  test: { include: ['src/**/*.test.ts'] },
});
