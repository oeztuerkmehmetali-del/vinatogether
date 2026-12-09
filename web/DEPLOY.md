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
TLS is a manual step after first boot (needs the floating IP attached), then HSTS by hand:

    sudo certbot --nginx -n --agree-tos -m <mail> --redirect \
      -d 192-52-42-129.sslip.io -d tools.fr-03760a70.vm.2.fr.bwcloud-os-instance.de
    # /assets/ has its own add_header lines, which cancel server-level ones, so it needs HSTS too
    sudo sed -i -e '/ssl_dhparam/a\    add_header Strict-Transport-Security "max-age=31536000" always;' \
      -e '/immutable" always;/a\    add_header Strict-Transport-Security "max-age=31536000" always;' \
      /etc/nginx/sites-available/vinatogether && sudo nginx -t && sudo systemctl reload nginx

## Shared runs across networks (TURN relay)
Phones on mobile data and machines behind strict NAT need a TURN relay to join a shared run. Users set nothing: the
deployer bakes the relay into the build.

    VITE_TURN_URLS="turn:relay.example.org:3478,turns:relay.example.org:443" \
    VITE_TURN_USERNAME="..." VITE_TURN_CREDENTIAL="..." npm run build

The values end up in the public JavaScript, so anyone can read them: use credentials restricted to this site's
domain, rate-limited, or short-lived. All three variables are required; a URL without username and credential is
ignored. Without them the build only connects peers directly.

Short-lived credentials (preferred): set `VITE_TURN_ENDPOINT` to a URL that returns either a list of ICE servers
(Metered credentials API) or `{ "iceServers": ... }` (a small Cloudflare Worker that calls Cloudflare's TURN key API
with its secret). The page fetches it on each join, so no long-lived secret sits in the bundle. The endpoint must
send CORS headers for the site's origin. If it fails or takes over 5 s, the static variables above (or direct
connections) are used.

## Check
`npm run check:isolation` (headless Chrome against the preview server) prints `crossOriginIsolated = true`.
Third-party assets must be same-origin or send `Cross-Origin-Resource-Policy: cross-origin`, otherwise COEP blocks them.
