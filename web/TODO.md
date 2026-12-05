# Security & Public Trust Badges — TODO

Checklist of **100% free, independently verifiable** security badges and trust indicators to add before public release so hesitant users and university IT teams can verify VinaTogether's browser sandbox and P2P sharing safety in one click.

## Already implemented & verified in codebase
- [x] **Zero-trust physical pose verification (`src/share/verify.ts`):** Every peer result is checked against canonical SHA-256-locked ligand topology, covalent bond-length invariance, search-box bounds, and exact Vina physical energy (`directInter` + `intraEnergy`) in `< 0.3 ms` before acceptance.
- [x] **Protocol anti-spoofing & DoS guards (`src/share/campaign.ts`, `join.ts`, `room.ts`, `src/ui/resume.ts`):** Strict peer-ID allowlist (blocks `\x00` winner hijacking and prototype pollution), 32 MB input cap, bounded search parameters (`exhaustiveness <= 128`, `modes <= 20`, `box <= 100 Å`), HTTPS-only TURN credential fetches, and per-peer sliding-window message rate limits.
- [x] **Strict Content-Security-Policy & isolation headers (`public/_headers`, `vite.config.ts`, `index.html`):** Zero `'unsafe-inline'` scripts, zero `'unsafe-eval'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `COOP`/`COEP`/`CORP` cross-origin isolation.
- [x] **Automated adversarial security test suite (`src/share/security.test.ts`):** 230/230 tests passing across 27 test files.

---

## Pending TODOs (free public badges & UI trust indicators)

### 1. MDN / Mozilla HTTP Observatory `A+` & SecurityHeaders.com `A+` badges (Live URL scan, free)
- [ ] Add `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` to `public/_headers` and mirror all security headers (`Content-Security-Policy`, `Referrer-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Permissions-Policy`, `Strict-Transport-Security`) into `deploy/bwcloud-user-data.yaml` and `/etc/nginx/sites-available/vinatogether` (both `/` and `/assets/` locations; see `DEPLOY.md` note on nginx `add_header` inheritance).
- [ ] Note on MDN Observatory CSP bonus: if `style-src 'unsafe-inline'` deducts bonus points on MDN Observatory, move the remaining inline `style="..."` attributes in `index.html` and `src/ui/panel.ts` into CSS classes so `style-src 'self'` has zero `'unsafe-inline'` as well (`100+` `A+` score).
- [ ] Once the public domain is live over HTTPS, run a free scan at `https://developer.mozilla.org/en-US/observatory` and `https://securityheaders.com`, then add the clickable `Mozilla Observatory A+` badge to `README.md` and the in-app security popover.

### 2. GitHub Actions Security Audit + CodeQL Badges (Public repo CI, free)
- [ ] Add `.github/workflows/ci-security.yml` running `npm ci && npm test && npm run build && npm run check:isolation` on every push/PR so the public repo displays a live passing **Tests & Security Suite** badge.
- [ ] Enable GitHub's free built-in **CodeQL** workflow (`.github/workflows/codeql.yml`, JavaScript/TypeScript + C++) and **Dependabot** alerts on the public repository, and add the live `CodeQL: passing` badge to `README.md`.

### 3. Linux Foundation OpenSSF Badges (Open-source supply chain, free)
- [ ] Add `.github/workflows/scorecard.yml` (`ossf/scorecard-action`) to publish a live **OpenSSF Scorecard** badge (`https://securityscorecard.dev/viewer/?uri=github.com/<org>/<repo>`).
- [ ] Optional: complete the free self-certification form at `https://www.bestpractices.dev` for an **OpenSSF Best Practices** passing badge.

### 4. In-App Clickable "Sandboxed & Verified" Shield Pill (`src/ui/panel.ts`, free)
- [ ] Add a compact, unobtrusive `<details>` shield pill next to the **Add compute & share** / **Leave shared run** controls that expands on click to show 4 plain facts for hesitant collaborators:
  1. **Browser Sandbox Only:** Runs in WebAssembly/WebGPU inside this tab; cannot access local disk files, passwords, or other tabs.
  2. **Cryptographically Locked Inputs:** Shared links carry a 128-bit room secret and a **SHA-256** fingerprint of the exact protein, ligands, and box.
  3. **Physically Verified Results:** Incoming peer poses are independently rescored with the AutoDock Vina energy function in `< 1 ms`; forged or mismatched poses are rejected.
  4. **Direct Peer-to-Peer Network:** No central compute server stores your molecules (note: standard WebRTC shares participant IP addresses within the room unless behind a VPN or TURN relay), with a 1-click link to verify the live site on **Mozilla HTTP Observatory**.
