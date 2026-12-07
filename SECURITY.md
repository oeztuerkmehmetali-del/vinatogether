# Security, Privacy & Institutional Hosting Architecture (`SECURITY.md`)

**VinaTogether** — *Institute for Biology & CIBSS, University of Freiburg*  
**Security & Data Protection Contact:** Dr. Mehmet Ali Öztürk (`mehmet.oeztuerk@biologie.uni-freiburg.de`)

This document provides the technical security, privacy (GDPR), and network architecture reference for University IT departments, Chief Information Security Officers (CISOs), and Data Protection Officers (DPOs) evaluating or self-hosting VinaTogether.

---

## 1. Executive Summary: Why Browser Compute Pooling Is Safe to Host

A natural question when hearing *"multi-device browser compute sharing"* is whether joining a shared link allows another participant to run arbitrary code, inspect local files, reach campus-internal networks, or poison scientific results. **VinaTogether cannot do any of these by construction:**

1. **Fixed Mathematical Compute Only (Zero Arbitrary Code Execution):** Peers never exchange executable code, scripts, shaders, or WebAssembly binaries. Every browser runs its own static, same-origin-served AutoDock Vina/QuickVina physics engine (`wd-st.wasm`, `wd-mt.wasm`, and fixed WebGPU/WebGL2 shaders) inside the browser's hardware-isolated Web Worker / GPU sandbox. Peer messages contain strictly typed JSON molecular coordinates and scalar metadata only.
2. **Zero Server-Side Compute or Chemical Data Custody:** The web server (`bwCloud` Nginx) serves static files (`GET`/`HEAD` only) and proxies a zero-retention, loopback-bound ephemeral WebRTC handshake relay (`/vinatogether/relay`). Receptors, ligand libraries, SMILES strings, and docked 3D poses never touch server storage, databases, or HTTP logs.
3. **Explicit User Consent Before Any Network Activity (Zero-Click Immunity):** Single-device runs perform 100% of preparation and docking offline in the browser after page load. Opening a `#join=` link performs **zero** WebSocket, WebRTC, STUN, or IndexedDB operations until the user reads the peer-to-peer IP-disclosure banner and explicitly clicks **Join shared session**.
4. **Zero Third-Party Consumer Signaling Relays & Zero Persistent Tracking:** WebRTC signaling defaults exclusively to the institution's own HTTPS/WSS origin (`/vinatogether/relay`), eliminating external consumer relays. Ephemeral in-memory room identities (`identity: 'none'`) are discarded when the tab closes; no cookies, analytics, or persistent cross-session identifiers are stored.
5. **Cryptographic & Physical Zero-Trust Pose Verification:** Every shared session binds inputs to a **SHA-256** digest in the URL `#fragment`, authenticates peer result authorship with ephemeral per-room **ECDSA P-256** signatures, and physically re-evaluates every incoming 3D pose locally (`< 0.3 ms`) for covalent bond lengths, bond angles, tetrahedral chirality, distinct binding modes, and exact AutoDock Vina energy before accepting or ranking it.

---

## 2. Threat Model & Mitigations

| Threat / CISO & DPO Concern | Architectural Mitigation in VinaTogether |
|---|---|
| **Arbitrary code execution / XSS via malicious molecular files or peer messages** | Strict default-deny Content-Security-Policy (`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; object-src 'none'; frame-ancestors 'none'` — zero `'unsafe-inline'`, zero `'unsafe-eval'`). All DOM text is HTML-escaped or written via `textContent`. 3Dmol.js inputs pass through `sanitizeMolText()`, stripping SDF property blocks (`> <3DMOL_STYLE>`) before parsing to prevent prototype pollution. |
| **Drive-by IP disclosure when clicking a `#join=` link** | URL `#join=<sha256>.<secret>` stays in the client-side fragment (never transmitted in HTTP `GET` or `Referer: no-referrer`). Page load shows an explicit `#joinconsent` notice; no WebSocket or WebRTC `RTCPeerConnection` is created until the user clicks **Join shared session**. |
| **Forged or poisoned docking scores / distorted ligands from malicious peers** | Fail-closed physical verifier (`web/src/share/verify.ts`) checks atom count & X-Score types, 1–2 covalent bond lengths (`±0.25 Å`), 1–3 bond-angle distances (`±0.375 Å`), signed tetrahedral chiral volumes at stereocenters, inter-mode heavy-atom RMSD (`≥ 0.5 Å`), box-centroid proximity (`+12 Å`), and exact AutoDock Vina energy (`±0.50 kcal/mol`), then overwrites peer affinities and RMSD bounds with locally computed values. |
| **Peer-ID grinding / Sybil tie-break manipulation across mesh forwarding** | Each browser generates an ephemeral non-extractable WebCrypto **ECDSA P-256** keypair per room (`web/src/share/sign.ts`). Result tie-break IDs (`author`) equal `SHA-256(rawPubKey)[0..24]`, direct senders are pinned to 1 keypair, forwarded unseen authors are capped (`≤ 8` per peer, `≤ 64` per room), and every `done` message carries an ECDSA-SHA256 signature over `(campaignId, ligandIdx, peer, author, SHA-256(canonicalJson(result)))`. |
| **Memory exhaustion / browser tab OOM from oversized WebRTC frames or malicious inputs** | Pre-allocation `onReceive` wire caps (`web/src/share/room.ts`) drop control frames `> 256 KB` and result frames `> 2 MB` (`> 34 MB` only while a guest awaits initial SHA-256-verified inputs) *before* buffer allocation or `JSON.parse`. Single-pass `unpack()` enforces nesting depth (`≤ 32`), typed-array element caps (`2,000,000`), and `Object.defineProperty` key creation (immune to `__proto__`). |
| **Wasm / WebGPU parser crashes or infinite loops on malformed structures** | Native C++/Wasm boundary (`webdock_api.cpp`, `parse_pdbqt.cpp`) wraps all entry points and worker threads in `try/catch`, joins threads on teardown, enforces atom (`≤ 2,000`), branch (`≤ 256`), coordinate, and 64-bit grid-volume caps, and compiles with `-sSTACK_OVERFLOW_CHECK=1` and `1 GB` memory ceilings. Preparation Web Workers (`obabel`, `reduce`, `fpocket`) run under a 60 s idle-resetting watchdog that terminates hung workers (`Worker.terminate()`) and isolates healthy ligands individually. |
| **Spreadsheet formula injection in exported screening tables (`.csv`)** | `buildResultsCsv()` (`web/src/ui/export.ts`) neutralizes non-numeric cells beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` per OWASP CWE-1236 while preserving signed numeric kcal/mol affinities. |
| **Abuse of the institutional signaling relay for general data storage or spam** | `web/deploy/nostr-relay.py` binds only to `127.0.0.1:7777` behind Nginx TLS, disables access logs, accepts **only** ephemeral NIP-01 signaling kinds `20000..29999` with `#x` topic tags and `≤ 64 KB` frames, enforces per-IP connection (`≤ 16`) and message rate limits, writes **zero** bytes to disk, and runs under systemd `DynamicUser=yes`, `ProtectSystem=strict`, `NoNewPrivileges=yes`, and `MemoryMax=128M`. |

---

## 3. Network, Transport & HTTP Header Posture

Production deployments (`deploy/bwcloud-user-data.yaml`) enforce:

- **Inbound Firewall (`ufw` & cloud security group):** Only TCP `80` (301 redirect to HTTPS), TCP `443` (TLS 1.2 & TLS 1.3 only), and key-only SSH (`PermitRootLogin no`, `PasswordAuthentication no`).
- **HTTP Security Headers on All Responses:**
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`
  - `Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://<institutional-host>; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cross-Origin-Embedder-Policy: require-corp`
  - `Cross-Origin-Resource-Policy: same-origin`
  - `Referrer-Policy: no-referrer`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), hid=(), serial=(), display-capture=(), screen-wake-lock=(self)`

---

## 4. Data Protection & GDPR Assessment (EU 2016/679)

- **Scientific Data (Receptors, Ligands, Poses):** Processed exclusively in volatile browser memory and user-controlled local browser storage (`IndexedDB` `webdock` autosave, deletable in one click via *Discard*). Never transmitted to the hosting institution's servers.
- **Personal Data in Single-Device Mode:** Standard HTTPS static-file delivery only; no cookies, no telemetry, no third-party requests (`connect-src` restricts network calls to `'self'`).
- **Personal Data in Opt-In Multi-Device Mode (`Add compute & share` / `Join shared session`):**
  - **Lawful Basis & Transparency:** Triggered strictly by explicit user action after clear UI disclosure.
  - **Signaling Relay:** Processes transient encrypted SDP/ICE packets in RAM (max 90 s announcement TTL) with `access_log off` and hashed in-memory rate-limit counters (zero IP addresses or payloads written to disk).
  - **WebRTC / STUN:** Direct browser-to-browser WebRTC DataChannels (DTLS-encrypted) and `stun:stun.cloudflare.com:3478` necessarily process participating client IP addresses during the active session to traverse NATs, identical to any WebRTC video/collaboration call. Institutions requiring 100% campus-internal traffic can point `VITE_STUN_URLS` and `VITE_NOSTR_RELAYS` to campus-hosted endpoints at build time.

---

## 5. Self-Hosting & Air-Gapped / Campus-Internal Deployment

Campus IT teams can build and host VinaTogether completely independently:

```bash
cd web
npm ci
npx vitest run   # Runs full unit + adversarial security test suite
VITE_NOSTR_RELAYS="wss://docking.uni-example.edu/vinatogether/relay" \
VITE_STUN_URLS="stun:stun.uni-example.edu:3478" \
npm run build
```

Deploy `web/dist/` behind any static HTTPS server using the headers in `web/deploy/bwcloud-user-data.yaml` and run `web/deploy/nostr-relay.py` under the provided `vinatogether-relay.service` systemd unit.

---

## 6. Vulnerability Disclosure

Please report suspected security or privacy issues directly to **Dr. Mehmet Ali Öztürk** (`mehmet.oeztuerk@biologie.uni-freiburg.de`). Reports are acknowledged within 48 hours and patched promptly in the public repository and hosted University of Freiburg instance.
