import { defineConfig } from 'vitest/config';

// COOP/COEP give crossOriginIsolated (SharedArrayBuffer for wasm-mt); CSP + framing/referrer headers harden P2P link sharing.
const commonHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
const prodCsp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob: https: wss:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";
const devCsp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob: http: https: ws: wss:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'";

export default defineConfig({
  base: './',
  server: { headers: { ...commonHeaders, 'Content-Security-Policy': devCsp } },
  preview: { headers: { ...commonHeaders, 'Content-Security-Policy': prodCsp }, allowedHosts: ['.ts.net'] }, // reachable through the Tailscale funnel
  worker: { format: 'es' },
  build: { target: 'es2022' },
  test: { include: ['src/**/*.test.ts'] },
});
