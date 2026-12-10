# Deploy

Static build: `npm run build` -> `dist/`. Threaded Wasm needs `SharedArrayBuffer`, which needs the page to be
cross-origin isolated. Every response (HTML, JS, workers, wasm) must carry:

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp

Without them the app still runs: it falls back to single-thread Wasm (backend badge shows `wasm-st`). WebGPU does not need them.

## Hosts that allow custom headers
- Netlify / Cloudflare Pages: `public/_headers` is copied to `dist/_headers` and applies the two headers to `/*`.
- nginx: `add_header Cross-Origin-Opener-Policy same-origin always; add_header Cross-Origin-Embedder-Policy require-corp always;`
  Compress and cache the Wasm (hashed names under `/assets/` never change; `application/wasm` is not in nginx's default `gzip_types`):

      gzip on;
      gzip_types application/wasm application/javascript text/css application/json;
      # brotli on; brotli_types application/wasm application/javascript text/css application/json;   (ngx_brotli module)
      location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable" always; }
      # add_header in a location drops inherited ones: repeat the two Cross-Origin-* lines inside it.

  Netlify / Cloudflare Pages get the same `/assets/*` cache header from `public/_headers`.

## GitHub Pages (no custom headers)
Not supported natively. Workaround: a service worker that re-serves same-origin responses with the two headers
(the `coi-serviceworker` pattern, reload once after first registration). Not implemented or tested here; if the
backend badge shows `wasm-st` after deploy, check `crossOriginIsolated` in the console.

## bwCloud VM "tools" (Freiburg, project fr-03760a70)
Ubuntu 24.04, p1.tiny, network public-nat + floating IP 192.52.42.129. Provisioned with
`deploy/bwcloud-user-data.yaml` (nginx with the headers above, certbot, fail2ban); ssh alias `bwcloud-tools`.
Build and deploy the static bundle: `DEPLOY_TARGET="bwcloud-tools:/srv/vinatogether/dist/" bash scripts/sync-all.sh [--watch]`
builds `dist/` (syncing `LICENSE`, `SECURITY.md`, `THIRD_PARTY_LICENSES.md`, and `VinaTogether_paper.pdf` into `public/`) and mirrors it atomically to the server.
URL: `https://vinatogether.192-52-42-129.sslip.io/` (dedicated Browser Origin vhost `vinatogether-isolated`, with legacy `/vinatogether/` and `https://192-52-42-129.sslip.io/vinatogether/` 301-redirected; for permanent campus branding, point a university DNS `A`/`AAAA` record such as `vinatogether.biologie.uni-freiburg.de` at `192.52.42.129` / `2001:7c0:2300:1048:f816:3eff:fe1c:5950`). Let's Encrypt cert renewed automatically by `certbot.timer`.
TLS certificates (replacing the first-boot snakeoil placeholders in `deploy/bwcloud-user-data.yaml`) are provisioned once after the floating IP is attached using Let's Encrypt webroot validation for both the web origin and the TURN SNI hostname:

    sudo certbot certonly --webroot -w /var/www/html -n --agree-tos -m <mail> \
      -d vinatogether.192-52-42-129.sslip.io -d turn.192-52-42-129.sslip.io
    # Point /etc/nginx/sites-available/vinatogether-isolated (:8443) and the :5350 TURN stream block
    # at /etc/letsencrypt/live/vinatogether.192-52-42-129.sslip.io/{fullchain,privkey}.pem,
    # then: sudo nginx -t && sudo systemctl reload nginx

Security headers (HSTS, CSP, COOP, COEP, CORP, Referrer-Policy, X-Frame-Options) are applied centrally via `/etc/nginx/snippets/vinatogether-security-headers.conf`, which is included in every `location` block (including `/assets/`, `/turn`, and `/relay`). `coturn` runs on loopback `127.0.0.1:3478` (`no-tls`, `no-dtls`, zero-log) behind Nginx stream TLS termination (`:443` SNI -> `127.0.0.1:5350` -> `127.0.0.1:3478`), while `/turn` mints 15-minute HMAC-SHA1 credentials via `vinatogether-relay.service`.

## Shared runs across networks (TURN relay)
Phones on mobile data and machines behind strict NAT need a TURN relay to join a shared run. Users set nothing:

**Short-lived credentials (default & recommended):** On HTTPS hosts (including the Freiburg bwCloud deployment), the app automatically fetches ephemeral 15-minute HMAC-SHA1 credentials on each join from same-origin `./turn` (or a custom `VITE_TURN_ENDPOINT` returning a list of ICE servers or `{ "iceServers": ... }`), so zero long-lived TURN secrets ever appear in the JavaScript bundle. Set `VITE_TURN_ENDPOINT=none` to disable dynamic fetches.

**Static fallback (optional, static-only hosts without a `/turn` endpoint):** Deployers without a token-minting endpoint may bake domain-restricted credentials into a private build (`sync-all.sh` explicitly clears `VITE_TURN_*` so public bundles never leak local credentials):

    VITE_TURN_URLS="turn:relay.example.org:3478,turns:relay.example.org:443" \
    VITE_TURN_USERNAME="..." VITE_TURN_CREDENTIAL="..." npm run build

All three variables are required; a URL without username and credential is ignored. If no TURN endpoint or credentials are configured, peers connect directly over STUN.

## Check
`npm run check:isolation` (headless Chrome against the preview server) prints `crossOriginIsolated = true`.
Third-party assets must be same-origin or send `Cross-Origin-Resource-Policy: cross-origin`, otherwise COEP blocks them.
