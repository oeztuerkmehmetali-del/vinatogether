# VinaTogether — Security, Privacy & Institutional Hosting Brief

| Field | Details |
| :--- | :--- |
| **Service** | VinaTogether (Browser-Based Molecular Docking & Opt-In Peer Compute) |
| **Institution** | Institute for Biology II & CIBSS, Albert-Ludwigs-Universität Freiburg |
| **Technical Contact** | Dr. Mehmet Ali Öztürk (`mehmet.oeztuerk@biologie.uni-freiburg.de`, Tel. `+49 761 203-2693`) |
| **Data Protection Officer** | `datenschutzbeauftragter@uni-freiburg.de` |

This brief summarizes the security architecture, data-protection compliance (GDPR, LDSG BW,
TDDDG, § 5 DDG), and open-source licensing posture of VinaTogether for University IT teams,
Chief Information Security Officers (CISOs), and Data Protection Officers (DPOs).

---

## 1. Quick Answers for IT & Data Protection Reviewers

| Question | Answer |
| :--- | :--- |
| **Are proteins or ligands uploaded to the server?** | **No.** All preparation and docking run locally in the user's browser. |
| **Can a peer run arbitrary code on another device?** | **No.** Peers exchange only JSON 3D coordinates and scalar numbers—never code or shaders. |
| **Does VinaTogether share a browser origin with other apps?** | **No.** Hosted on a dedicated origin (`vinatogether.*`) with `Origin-Agent-Cluster: ?1`. |
| **What happens before a user clicks *Join* on an invite link?** | **Zero** WebSocket, WebRTC, STUN, or `IndexedDB` activity occurs prior to consent. |
| **Are cookies, accounts, or analytics used?** | **No.** Ephemeral in-memory session keys only; zero cookies or persistent user IDs. |
| **How are peer-submitted poses and scores verified?** | **Geometry and energy only.** Every received 3D pose is locally verified for chemical geometry and physically re-scored (`< 0.1 ms/pose`; `~0.7–1.1 ms` per 9-mode ligand with signature verification) before acceptance, preventing falsified scores or distorted structures from entering rankings. Because lightweight verification checks physical consistency rather than remote search effort, an adversarial link holder could still return valid, poorly docked poses to consume ligand slots; private invite links are therefore intended for invited collaborators (labs, teams, or courses). |
| **Does the signaling or TURN relay log IP addresses or payloads?** | **No.** Both our BIP-340 signaling relay (`web/deploy/nostr-relay.py`), nginx `/relay` and `/turn` proxy access logs (`access_log off;`; only `error`-level rate-limit rejections go to `/var/log/nginx/error.log` for `fail2ban`), and TLS-443 `coturn` (`no-stdout-log`, `log-file=/dev/null`) run zero-payload in RAM, auditable in `web/deploy/bwcloud-user-data.yaml`. |

---

## 2. Core Browser & Peer-to-Peer Security Controls

### 2.1 Dedicated Browser Origin & Static Hosting
- VinaTogether runs on its own dedicated HTTPS virtual host
  (`https://vinatogether.192-52-42-129.sslip.io/`, or a campus-assigned FQDN
  such as `vinatogether.cibss.uni-freiburg.de`).
- Legacy URLs on shared lab servers return an immediate HTTP `301` redirect so no co-hosted
  application shares VinaTogether's browser origin (`RFC 6454`) or `IndexedDB` storage.
- Nginx serves static assets (`GET`/`HEAD` only) and proxies two loopback endpoints: WebSocket
  signaling (`/relay`) and short-lived TURN token minting (`/turn`), both served in-RAM by
  `nostr-relay.py`. No server-side file uploads, databases, or docking compute backends exist on
  the VinaTogether origin.

### 2.2 Fixed Physics Compute Only (Zero Code Exchange)
- Every browser executes its own same-origin AutoDock Vina / QuickVina WebAssembly binaries
  (`wd-st.wasm`, `wd-mt.wasm`) and compiled WebGPU/WebGL2 shaders inside isolated Web Workers.
- Strict Content-Security-Policy (`default-src 'none'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self'`) blocks all inline scripts, `eval()`, inline styles, and external scripts.
- All molecular structure text passed to 3Dmol.js is filtered through `sanitizeMolText()`
  (`web/src/ui/molSanitize.ts`) to strip `> <3DMOL_STYLE>` blocks and prevent prototype
  pollution across `\n`, `\r\n`, and `\r` line endings.

### 2.3 Zero-Click Consent Gate on Invite Links
- Shared room parameters (`#join=<sha256>.<secret>`) stay strictly inside the client-side URL
  fragment (`Referrer-Policy: no-referrer`) and are never transmitted in HTTP requests.
- Opening an invite link shows an explicit IP-disclosure consent prompt before creating any
  WebSocket, WebRTC, STUN, or `IndexedDB` state.
- Users can leave a shared run at any time (*Leave shared run*) and erase local browser
  autosaves in one click (*Clear saved copy* or *Discard*).

### 2.4 Cryptographic & Local Physical Pose Verification
- **Input Integrity:** Guests verify that received session inputs stay below `32 MB`, match
  the invite link's **SHA-256** digest, contain no pre-stuffed results, and obey bounded
  docking settings (exhaustiveness `1–128`, modes `1–20`, box side `≤ 60 Å` pocket or `≤ 100 Å` Wide).
- **Authenticated Result Authorship:** Each peer generates a non-extractable WebCrypto
  **ECDSA P-256** keypair per room (`web/src/share/sign.ts`), binding its `author` fingerprint
  1-to-1 to its authenticated WebRTC transport channel and blocking peer-ID grinding,
  self-impersonation, and third-party ID squatting.
- **Local Physics Re-Scoring (`< 0.1 ms/pose`; `~0.7 ms` per 9-mode ligand):** Before recording any peer pose,
  `web/src/share/verify.ts` verifies atom counts and X-Score types, rigid torsion-segment
  distances (`±0.15 Å`), 1–2 covalent bond lengths (`±0.25 Å`), 1–3 angle distances
  (`±0.375 Å`), signed tetrahedral chirality, inter-mode heavy-atom RMSD (`≥ 0.5 Å`),
  per-heavy-atom snapped grid-box containment (`±0.25 Å`), intramolecular clash ceiling
  (`E_intra ≤ max(2.0, refIntra + 2.0)` kcal/mol), and exact AutoDock Vina energy (`±0.50 kcal/mol`), replacing
  claimed affinities with locally computed canonical scores.
- **Scope of Local Verification:** Physical re-scoring guarantees that every accepted pose is geometrically valid and carries its exact locally computed Vina energy, ensuring that top-ranked candidates are physically genuine. Because verifying how many search iterations a remote browser executed is outside sub-millisecond client-side checking, an adversarial link holder could still submit valid, poorly docked poses to occupy ligand slots and degrade campaign recall; private room links are therefore intended for invited collaborators rather than anonymous public workers.

### 2.5 Memory Caps, Worker Watchdogs & Safe Exports
- **Pre-Parse Wire Caps & Flood Controls:** WebRTC DataChannels drop control frames `> 256 KB`
  and pose frames `> 2 MB` *before* buffer allocation or JSON parsing (anti-entropy `have` sync
  paginates in `1,000`-ligand frames to stay under `256 KB` at `5,000+` compounds), with single-pass depth
  (`≤ 32`), typed-array element caps (`≤ 2,000,000`), bounded large-input windows during initial
  join (`≤ 4` transfers per 15 s), and per-peer `want`/`have` rate limiters (`1`/`4` per 10 s).
- **Bounded WebAssembly Sandboxes:** All six Wasm modules are compiled with
  `-sSTACK_OVERFLOW_CHECK=1`, `1–4 MB` stacks, explicit memory ceilings (`1 GB` preparation,
  `4 GB` docking, `1 GiB` grid-map cap), and a `60 s` Web Worker watchdog (`Worker.terminate()`).
- **Safe File Exports:** Self-contained PyMOL `.p1m` sessions run inside PyMOL's restricted
  non-Python safe mode (`embed` / `load_embedded` with strictly whitelisted PDB records and
  sanitized object names); CSV/SDF/PDBQT helpers neutralize leading spreadsheet formula characters
  per OWASP CWE-1236, enforce fixed column widths, and escape record delimiters (`$$$$`, `>`).

---

## 3. Signaling Relay & Server Infrastructure Posture

### 3.1 Zero-Retention Signaling & Ephemeral TLS-443 TURN Relays
- **Signaling Relay (`web/deploy/nostr-relay.py`):** Binds exclusively to `127.0.0.1:7777` behind Nginx TLS termination, enforces HTTP `Origin` allowlisting, rejects wildcard `REQ` filters (requiring ephemeral kinds `20000–29999` and `#x` topics `≥ 16` chars), verifies **NIP-01 SHA-256 event IDs** and **BIP-340 secp256k1 Schnorr signatures** on every event via native `libsecp256k1` (failing closed at startup unless `RELAY_ALLOW_PURE_PYTHON=1`), caps event fan-out at **64 receivers per event** and **64 concurrent connections per NAT address** (supporting full 64-student campus Wi-Fi classrooms), and enforces IPv6 `/64` HMAC-bucketed quotas under systemd `DynamicUser=yes`, `ProtectSystem=strict`, `NoNewPrivileges=yes`, and `MemoryMax=128M`, with disk logs disabled.
- **Institutional TLS-on-443 TURN Relay (`coturn` + `/turn`):** Strict campus firewalls (`eduroam`) and mobile 4G/5G carrier NATs traverse NAT via a self-hosted `coturn` instance multiplexed on TCP port `443` (`turns:turn.<domain>:443?transport=tcp` via Nginx `stream` SNI + PROXY protocol). Short-lived 15-minute HMAC-SHA1 credentials are minted per join via same-origin `/turn` authenticated by a single-use room-scoped BIP-340 Schnorr + SHA-256 proof-of-work `X-Turn-Auth` token (zero static credentials in JS), with `no-tcp-relay`, `no-loopback-peers`, full RFC-1918 / `169.254.0.0/16` metadata / Docker-bridge / IPv6 ULA SSRF deny lists, and `log-file=/dev/null` (`no-stdout-log`).

### 3.2 Transport, Firewall & Mandatory HTTP Headers
- **TLS & Firewall:** HTTP/2 over TLS 1.2 / 1.3 (AEAD-only ECDHE/DHE GCM & CHACHA20-POLY1305,
  `ssl_session_tickets off`); `ufw` permits only TCP `80` (301 to HTTPS), `443`, UDP `49152–49651`
  (for `coturn` media relays), and key-only SSH (`PermitRootLogin no`, `PasswordAuthentication no`,
  `AllowTcpForwarding no`, `AllowAgentForwarding no`), monitored by `fail2ban` (`sshd` and `nginx-limit-req`).
- **Response Headers Applied Across the VinaTogether Origin:**

```http
Strict-Transport-Security: max-age=63072000; includeSubDomains
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://<vinatogether-origin>; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
Origin-Agent-Cluster: ?1
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), hid=(), serial=(), display-capture=(), screen-wake-lock=(self)
```

> **Campus Production DNS Note:** The public demonstration host uses
> `vinatogether.192-52-42-129.sslip.io`. For permanent campus production, University IT should
> assign a university-managed DNS `A` + `AAAA` record (e.g.,
> `vinatogether.cibss.uni-freiburg.de` -> `192.52.42.129` /
> `2001:7c0:2300:1048:f816:3eff:fe1c:5950`) to remove reliance on external `sslip.io` DNS.

---

## 4. GDPR, Terminal Storage & Open-Source Compliance

### 4.1 Processing Operations & Legal Bases (GDPR / LDSG BW / TDDDG)

| Activity | Data Processed | Storage / Retention | Legal Basis |
| :--- | :--- | :--- | :--- |
| **Single-device docking** | Receptor, ligands, 3D poses | Local browser RAM & local `IndexedDB` (`webdock`) only; zero server transfer; one-click erase via *Clear saved copy* | § 25(2) Nr. 2 TDDDG (user-requested run recovery) |
| **Static HTTPS delivery** | Client IP, timestamp, URL, User-Agent | 7 days on bwCloud Nginx (`rotate 7`), then auto-deleted | Art. 6(1)(e) GDPR + § 4 LDSG BW; Art. 6(1)(f) GDPR |
| **Opt-in room signaling** | Ephemeral encrypted WebRTC SDP & `/64` HMAC rate counter | RAM only (max 90 s TTL); zero disk logs | Art. 6(1)(a) GDPR (explicit click consent; revocable via *Leave*) |
| **Opt-in WebRTC, TURN & STUN** | Participating client IP & UDP/TLS port | Active session only (zero-log University `coturn` on TLS 443 + `stun:stun.cloudflare.com:3478`, Cloudflare USA) | Art. 6(1)(a) GDPR, § 25(1) TDDDG, EU-US DPF (Art. 45 GDPR) |

### 4.2 Open-Source & GPL-2.0 § 3(a) Redistribution
- **VinaTogether First-Party License:** VinaTogether itself is open-source: the browser
  application, WebGPU/WebGL2 shaders, peer verification, signaling relay, and benchmark/paper
  scripts are licensed under the **MIT License** (`Copyright (c) 2026 Mehmet Ali Öztürk and
  Simon J. Elsässer`, `LICENSE` in the repository; served at `./LICENSE.txt` on the web host),
  and the unified C++/Wasm docking engine (`engine/`, `wd-st.wasm`, `wd-mt.wasm`) is licensed
  under **Apache-2.0**.
- **Complete Verbatim Third-Party Notices:** Full license texts for all third-party components
  (GPL-2.0 for standalone `obabel.wasm`, Apache-2.0, BSL-1.0, UCSF `libpdb`, MIT, BSD-3-Clause,
  Qhull, and CC BY-SA 3.0) are shipped in `THIRD_PARTY_LICENSES.md` (`web/public/licenses.html`
  in the repository; served at `./THIRD_PARTY_LICENSES.txt` and `./licenses.html` on the web host).
- **Same-Server Corresponding Source:** Satisfying GPL-2.0 § 3(a) without external GitHub
  dependency, the complete buildable Open Babel 3.1.1 Wasm source archive is hosted directly
  on the live web server at `./source/obabel-3.1.1-vinatogether-src.tar.gz`.

---

## 5. Self-Hosting on Campus Infrastructure

```bash
cd web
npm ci
npx vitest run   # Runs 269 unit, cryptographic, parser & Wasm security tests
pytest deploy/test_nostr_relay.py  # Runs 5 signaling & TURN auth relay tests
VITE_NOSTR_RELAYS="wss://vinatogether.uni-example.edu/relay" \
VITE_STUN_URLS="stun:stun.uni-example.edu:3478" \
VITE_CSP_CONNECT_SRC="wss://vinatogether.uni-example.edu" \
npm run build
```

1. Serve `web/dist/` on a dedicated institutional `server_name` using
   `web/deploy/bwcloud-user-data.yaml`.
2. Set `RELAY_ALLOWED_ORIGINS=https://vinatogether.uni-example.edu` in
   `vinatogether-relay.service`.
3. Place `obabel-3.1.1-vinatogether-src.tar.gz` in `/srv/vinatogether/source/`.

---

## 6. Vulnerability Disclosure

Report suspected security or data-protection issues to **Dr. Mehmet Ali Öztürk**
(`mehmet.oeztuerk@biologie.uni-freiburg.de`). Reports are acknowledged within 48 hours and
patched promptly in the public repository and the hosted University of Freiburg instance.
