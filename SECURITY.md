# Security, Privacy & Institutional Hosting Architecture (`SECURITY.md`)

**VinaTogether** — *Institute for Biology II & CIBSS, Albert-Ludwigs-Universität Freiburg*  
**Security & Data Protection Contact:** Dr. Mehmet Ali Öztürk (`mehmet.oeztuerk@biologie.uni-freiburg.de`, Tel. `+49 761 203-2693`)  
**University Data Protection Officer:** `datenschutzbeauftragter@uni-freiburg.de`

This document provides the technical security, privacy (GDPR / LDSG BW / TDDDG / § 5 DDG), open-source compliance, and network architecture reference for University IT departments, Chief Information Security Officers (CISOs), and Data Protection Officers (DPOs) evaluating or self-hosting VinaTogether.

---

## 1. Executive Summary: Why Browser Compute Pooling Is Safe to Host

A natural question when hearing *"multi-device browser compute sharing"* is whether joining a shared link allows another participant to run arbitrary code, inspect local files, reach campus-internal networks, or poison scientific results. **VinaTogether cannot do any of these by construction:**

1. **Fixed Mathematical Compute Only (Zero Arbitrary Code Execution):** Peers never exchange executable code, scripts, shaders, or WebAssembly binaries. Every browser runs its own static, same-origin-served AutoDock Vina/QuickVina physics engine (`wd-st.wasm`, `wd-mt.wasm`, and fixed WebGPU/WebGL2 shaders) inside the browser's hardware-isolated Web Worker / GPU sandbox. Peer messages contain strictly typed JSON molecular coordinates and scalar metadata only.
2. **Dedicated Browser Origin & Zero Server-Side Chemical Custody:** VinaTogether runs in its own isolated virtual host (`https://vinatogether.192-52-42-129.sslip.io/vinatogether/`, with legacy `/vinatogether/` URLs 301-redirected so no co-hosted lab applications share VinaTogether's RFC 6454 Browser Origin or `IndexedDB`). The vhost serves static files (`GET`/`HEAD` only) and proxies a zero-retention, loopback-bound ephemeral WebRTC handshake relay (`/vinatogether/relay`). Receptors, ligand libraries, SMILES strings, and docked 3D poses never touch server storage, databases, or HTTP logs.
3. **Explicit User Consent Before Any Network or Storage Activity (Zero-Click Immunity):** Single-device runs perform 100% of preparation and docking locally inside the browser after page load. Opening a `#join=` link performs **zero** WebSocket, WebRTC, STUN, or `IndexedDB` operations until the user reads the peer-to-peer IP-disclosure banner and explicitly clicks **Join shared session** (`loadLast()` is deferred on `#join=` URLs and checks `indexedDB.databases()` before opening storage).
4. **Zero Third-Party Consumer Signaling Relays & Zero Persistent Tracking:** WebRTC signaling defaults exclusively to VinaTogether's own HTTPS/WSS origin (`/vinatogether/relay`), eliminating external consumer Nostr relays and Google STUN servers. Ephemeral in-memory room identities (`identity: 'none'`) are discarded when the tab closes (`trystero_identity_v1` is actively purged); no cookies, analytics, or cross-session user identifiers are stored.
5. **Cryptographic & Physical Zero-Trust Pose Verification:** Every shared session binds inputs to a **SHA-256** digest in the URL `#fragment`, rejects pre-populated results in initial `inputs`, authenticates peer result authorship with bijective 1-to-1 per-room **ECDSA P-256** signatures, and physically re-evaluates every incoming 3D pose locally (`< 0.3 ms`) for rigid torsion-segment distance invariance, covalent bond lengths, bond angles, tetrahedral chirality, distinct binding modes, and exact AutoDock Vina energy before accepting or ranking it.

---

## 2. Threat Model & Mitigations

| Threat / CISO & DPO Concern | Architectural Mitigation in VinaTogether |
|---|---|
| **Same-Origin co-tenancy / cross-app `IndexedDB` access** | VinaTogether is isolated onto its own dedicated `server_name` (`vinatogether.192-52-42-129.sslip.io`, or a dedicated campus subdomain such as `vinatogether.biologie.uni-freiburg.de`) with zero co-hosted dynamic/upload endpoints. Legacy URLs on shared lab hosts issue an immediate HTTP `301` redirect (preserving client-side `#join=` fragments). |
| **Arbitrary code execution / XSS via malicious molecular files or peer messages** | Strict default-deny Content-Security-Policy (`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; object-src 'none'; frame-ancestors 'none'` — zero `'unsafe-inline'`, zero `'unsafe-eval'`), backed by a `<meta http-equiv="Content-Security-Policy">` fallback in `index.html`. All 3Dmol.js inputs pass through `sanitizeMolText()` (`web/src/ui/molSanitize.ts`), matching 3Dmol's `/\r\n|\r|\n/`, `startsWith('M  END')`, `trim() === '$$$$'`, and `>` tag rules to block `> <3DMOL_STYLE>` `Object.prototype` pollution. |
| **Drive-by IP disclosure or unsolicited storage when clicking a `#join=` link** | `#join=<sha256>.<secret>` stays in the client-side URL fragment (`Referrer-Policy: no-referrer`). On `#join=` URLs, neither WebSockets/WebRTC nor `IndexedDB` (`webdock`) are opened until the user clicks **Join shared session**. Users can erase local browser autosaves at any time in one click via **Clear saved copy** or **Discard**. |
| **Forged scores, pre-stuffed campaign inputs, or distorted internal ligand geometry** | Joining guests reject any `inputs` bundle containing non-empty `poses`, `ligand`, `secs`, or `lastRun`. Fail-closed verifier (`web/src/share/verify.ts`) enforces atom count & X-Score types, rigid torsion-segment all-pairs distance invariance (`±0.15 Å`, preventing frozen-amide/double-bond rotation, ring folding, and disconnected-fragment overlap), 1–2 covalent bond lengths (`±0.25 Å`), 1–3 angle distances (`±0.375 Å`), signed tetrahedral chiral volumes, inter-mode heavy-atom RMSD (`≥ 0.5 Å`), box-centroid proximity (`+12 Å`), and exact AutoDock Vina energy (`±0.50 kcal/mol`), overwriting peer scores and RMSD bounds with locally computed canonical `qvinaTable` values. |
| **Peer-ID grinding, self-impersonation, or Byzantine equivocation** | Ephemeral non-extractable WebCrypto **ECDSA P-256** keypairs (`web/src/share/sign.ts`) bind `author = SHA-256(rawPubKey)[0..24]` in a strict fail-closed 1-to-1 bijection with transport `peer` IDs, block remote self-impersonation (`m.peer === room.me`), cap unseen forwarded authors (`≤ 4` per peer, `≤ 64` per room), drop losing tie-break payloads in `O(1)` before hashing, and include signatures in `campaign.ts` heartbeat digests so equivocating peers cannot cause split-brain divergence. |
| **Memory exhaustion / browser tab OOM from oversized WebRTC frames or malicious inputs** | Pre-allocation `onReceive` wire caps (`web/src/share/room.ts`) drop control frames `> 256 KB` and result frames `> 2 MB` (`> 34 MB` only while a guest awaits initial SHA-256-verified inputs) *before* buffer allocation or `JSON.parse`. Single-pass `unpack()` enforces nesting depth (`≤ 32`), typed-array element caps (`2,000,000`), and `Object.defineProperty` key creation. |
| **Wasm / WebGPU parser crashes or infinite loops on malformed structures** | Native C++/Wasm docking modules (`wd-st.wasm`, `wd-mt.wasm`) wrap all entry points and worker threads in `try/catch`, join threads on teardown, enforce atom (`≤ 2,000` ligand, `≤ 500,000` receptor), branch (`≤ 256`), and `1 GiB` grid-map caps under `-sSTACK_OVERFLOW_CHECK=1` (`4 GB` Wasm address ceiling). Preparation Wasm binaries (`obabel.wasm`, `reduce.wasm`, `fpocket.wasm`) are compiled with `-sSTACK_OVERFLOW_CHECK=1`, `2–4 MB` stacks, and `-sMAXIMUM_MEMORY=1GB`, and run inside Web Workers governed by a 60 s idle-resetting watchdog (`Worker.terminate()` + single-ligand isolation). |
| **Spreadsheet formula & SDF delimiter injection in exported files** | `buildResultsCsv()` (`web/src/ui/export.ts`) neutralizes cells with leading whitespace + `=`, `+`, `-`, `@`, `|`, `%` or control characters per OWASP CWE-1236 while keeping signed numeric affinities intact; `buildPosesSdf()` and `buildPosesPdbqt()` enforce fixed-column numeric bounds and strip leading `$$$$` / `>` record delimiters. |
| **Abuse, wiretapping, or cache poisoning of the institutional signaling relay** | `web/deploy/nostr-relay.py` binds only to `127.0.0.1:7777`, enforces HTTP `Origin` allowlisting (blocking cross-origin website abuse), rejects wildcard `REQ` filters (requiring explicit ephemeral `kinds` `20000..29999` and `#x` topics `≥ 16` chars), verifies **NIP-01 SHA-256 event IDs** and **BIP-340 secp256k1 Schnorr signatures** on every event, buckets rate limits by IPv6 `/64` HMAC digests, caps JSON depth (`≤ 16`), enforces 15 s unsubscribed / 180 s idle / 2 s send timeouts, disables both `access_log` and `error_log` on `/vinatogether/relay`, writes **zero** bytes to disk, and runs under systemd `DynamicUser=yes`, `ProtectSystem=strict`, `NoNewPrivileges=yes`, and `MemoryMax=128M`. |

---

## 3. Network, Transport, DNS & HTTP Header Posture

Production deployments (`web/deploy/bwcloud-user-data.yaml`) enforce:

- **Dedicated Origin & Institutional DNS Note:** The public demonstration vhost runs on `https://vinatogether.192-52-42-129.sslip.io/vinatogether/` (`HTTP/2`, TLS 1.2 & TLS 1.3 AEAD-only ECDHE/DHE GCM & CHACHA20-POLY1305 ciphers, `ssl_prefer_server_ciphers off`, `ssl_session_tickets off`). For permanent institutional production hosting, campus IT should bind an institutional DNS `A`/`AAAA` record under university-controlled DNS (e.g., `vinatogether.biologie.uni-freiburg.de -> 192.52.42.129` / `2001:7c0:2300:1048:f816:3eff:fe1c:5950`), eliminating any reliance on external `sslip.io` wildcard DNS.
- **Inbound Firewall (`ufw` & `fail2ban`):** Only TCP `80` (301 redirect to HTTPS), TCP `443`, and key-only SSH (`PermitRootLogin no`, `PasswordAuthentication no`, `AllowAgentForwarding no`), with `fail2ban` active on both `sshd` and `nginx-limit-req`.
- **HTTP Security Headers on Every Response of the VinaTogether Origin:**
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  - `Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://<vinatogether-origin>; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `Referrer-Policy: no-referrer`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), hid=(), serial=(), display-capture=(), screen-wake-lock=(self)`

---

## 4. Data Protection, GDPR & Open-Source Compliance (EU 2016/679, LDSG BW, TDDDG § 25, GPL-2.0)

- **Scientific Data & Local Browser Storage (`IndexedDB` `webdock`):** Processed exclusively in volatile browser RAM and local device storage (`IndexedDB` `webdock`, with `navigator.storage.persist()` eviction protection requested once docking completes; § 25(2) Nr. 2 TDDDG). Deletable at any time in one click via **Clear saved copy** or **Discard**. Never transmitted to University servers.
- **Static HTTPS Security Logs:** Retained for **7 days** (`/etc/logrotate.d/nginx` `rotate 7`) solely for server security and availability (Art. 6(1)(e) GDPR in conjunction with § 4 LDSG BW; Art. 6(1)(f) GDPR), then deleted automatically. In single-device mode, zero WebSocket or third-party requests occur (`connect-src` restricts connections strictly to `'self'` and the institutional `wss://` relay origin, which is contacted only on opt-in sharing).
- **Opt-In Multi-Device Mode (Art. 6(1)(a) GDPR, § 25(1) TDDDG):**
  - Triggered strictly by explicit user click on *Add compute & share* or *Join shared session* (withdrawable at any time under Art. 7(3) GDPR via *Leave shared run*).
  - **Institutional Signaling Relay:** Zero disk writes (`access_log off`, `error_log /dev/null crit`), ephemeral HMAC-hashed `/64` rate-limit counters in RAM, 90 s announcement TTL.
  - **WebRTC & STUN:** DTLS-encrypted browser-to-browser DataChannels and **Cloudflare, Inc. (USA)** STUN (`stun:stun.cloudflare.com:3478`, covered by the EU-US Data Privacy Framework adequacy decision under Art. 45 GDPR) process participating client IP/port tuples during the active session for NAT traversal.
- **Open-Source & GPL-2.0 § 3(a) Compliance:** Verbatim license texts for all third-party components (GPL-2.0, Apache-2.0, BSL-1.0, UCSF `libpdb`, MIT, BSD-3-Clause, Qhull, CC BY-SA 3.0) are shipped at `./THIRD_PARTY_LICENSES.txt`, and the Complete Corresponding Source archive for standalone `obabel.wasm` is hosted directly on the same server at `./source/obabel-3.1.1-vinatogether-src.tar.gz`.

---

## 5. Self-Hosting & Campus-Internal Deployment

Campus IT teams can build and host VinaTogether on a dedicated institutional domain (`vinatogether.uni-example.edu`) with campus-internal signaling and STUN:

```bash
cd web
npm ci
npx vitest run   # Runs full unit + adversarial security & Wasm binary test suite
VITE_NOSTR_RELAYS="wss://vinatogether.uni-example.edu/vinatogether/relay" \
VITE_STUN_URLS="stun:stun.uni-example.edu:3478" \
VITE_CSP_CONNECT_SRC="wss://vinatogether.uni-example.edu" \
npm run build
```

Deploy `web/dist/` behind Nginx using `web/deploy/bwcloud-user-data.yaml` (setting `RELAY_ALLOWED_ORIGINS=https://vinatogether.uni-example.edu` in `vinatogether-relay.service`) and place `obabel-3.1.1-vinatogether-src.tar.gz` under `/srv/vinatogether/source/`.

---

## 6. Vulnerability Disclosure

Please report suspected security or privacy issues directly to **Dr. Mehmet Ali Öztürk** (`mehmet.oeztuerk@biologie.uni-freiburg.de`). Reports are acknowledged within 48 hours and patched promptly in the public repository and hosted University of Freiburg instance.
