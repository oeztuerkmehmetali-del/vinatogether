// Network side of a shared campaign: browsers that explicitly join the same link discover each other through the
// institutional zero-retention signaling relay and talk directly over encrypted WebRTC DataChannels.
import { clearUserIdentity, joinRoom, type JsonValue } from 'trystero';
import { schnorr } from '@noble/secp256k1';
import type { Transport } from './share';

export interface RoomEvents {
  message(from: string, msg: unknown): void;
  joined(peer: string): void;
  left(peer: string): void;
  error(text: string): void;
}
export interface OpenRoomOptions {
  /** True while a guest still awaits the initial campaign inputs payload; false once loaded (caps inbound wire transfers to 2 MB). */
  acceptLargeInputs?: () => boolean;
}
export interface Room extends Transport { leave(): void }
export type OpenRoom = (id: string, secret: string, on: RoomEvents, opts?: OpenRoomOptions) => Promise<Room>;

export const MAX_CTRL_WIRE_BYTES = 256 * 1024;
export const MAX_RESULT_WIRE_BYTES = 2 * 1024 * 1024;
export const MAX_INPUTS_WIRE_BYTES = 34 * 1024 * 1024;

const ICE_URL_RE = /^(?:stuns?|turns?):[^\s]{1,500}$/i;
const RELAY_URL_RE = /^(?:wss:\/\/[^\s]{1,500}|ws:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s]{0,400})?)$/i;
const SAFE_ENDPOINT_RE = /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$))/i;
const FALLBACK_INSTITUTIONAL_RELAY = 'wss://vinatogether.192-52-42-129.sslip.io/relay';

/** Explicit STUN list (defaults to Cloudflare STUN only; avoids Trystero's default Google STUN servers). */
export const stunFromEnv = (env: Record<string, string | undefined>): RTCIceServer[] => {
  const urls = (env.VITE_STUN_URLS ?? 'stun:stun.cloudflare.com:3478')
    .split(',')
    .map((u) => u.trim())
    .filter((u) => /^stuns?:[^\s]{1,500}$/i.test(u));
  return urls.length ? [{ urls }] : [{ urls: 'stun:stun.cloudflare.com:3478' }];
};
const STUN = stunFromEnv(import.meta.env);

/** Resolves institutional WebSocket signaling relay(s): explicit VITE_NOSTR_RELAYS, else same-origin `/relay` on HTTPS deployments. */
export const relaysFromEnv = (
  env: Record<string, string | undefined>,
  loc?: { protocol?: string; host?: string; pathname?: string },
): string[] => {
  const configured = (env.VITE_NOSTR_RELAYS ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter((u) => RELAY_URL_RE.test(u));
  if (configured.length) return configured;
  if (loc?.protocol === 'https:' && loc.host) {
    const dir = (loc.pathname ?? '/').replace(/\/[^/]*$/, '/');
    return [`wss://${loc.host}${dir}relay`];
  }
  return [FALLBACK_INSTITUTIONAL_RELAY];
};

/** Resolves dynamic short-lived TURN credentials endpoint: explicit VITE_TURN_ENDPOINT ('none' disables), else same-origin `./turn` on HTTPS. */
export const turnEndpointFromEnv = (
  env: Record<string, string | undefined>,
  loc?: { protocol?: string; host?: string; pathname?: string },
): string | undefined => {
  const configured = (env.VITE_TURN_ENDPOINT ?? '').trim();
  if (configured.toLowerCase() === 'none') return undefined;
  if (configured) return SAFE_ENDPOINT_RE.test(configured) ? configured : undefined;
  if (loc?.protocol === 'https:' && loc.host) {
    const dir = (loc.pathname ?? '/').replace(/\/[^/]*$/, '/');
    return `https://${loc.host}${dir}turn`;
  }
  return undefined;
};

// TURN relay for peers behind strict NAT / mobile carriers; baked in at build time by the deployer, phone users set nothing
export const turnFromEnv = (env: Record<string, string | undefined>) => {
  const urls = (env.VITE_TURN_URLS ?? '').split(',').map((u) => u.trim()).filter((u) => ICE_URL_RE.test(u));
  const { VITE_TURN_USERNAME: username, VITE_TURN_CREDENTIAL: credential } = env;
  // a turn: url without both credentials makes RTCPeerConnection throw, which would block direct joins too
  return urls.length && username && credential ? [{ urls, username, credential }] : undefined;
};
const TURN = turnFromEnv(import.meta.env);
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Generates a short-lived room-scoped BIP-340 Schnorr + 16-bit SHA-256 PoW token for `/turn` credential minting. */
export async function buildTurnAuth(roomId: string, powBits = 16): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  const kp = schnorr.keygen();
  const pubHex = toHex(kp.publicKey);
  const ts = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const roomDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(roomId)));
  const roomTag = toHex(roomDigest.slice(0, 8));
  const shift = 32 - Math.max(0, Math.min(24, powBits));
  for (let n = 0; n < 2_000_000; n++) {
    const nonce = n.toString(16);
    const msg = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`vt-turn:${pubHex}:${ts}:${nonce}:${roomTag}`)));
    const top = ((msg[0] << 24) | (msg[1] << 16) | (msg[2] << 8) | msg[3]) >>> 0;
    if (powBits === 0 || (top >>> shift) === 0) {
      const sig = await schnorr.signAsync(msg, kp.secretKey);
      return `${pubHex}:${ts}:${nonce}:${roomTag}:${toHex(sig)}`;
    }
  }
  return undefined;
}

// short-lived credentials (Cloudflare via a small Worker, Metered's credentials API): fetched per join; any failure
// falls back to the static TURN above so a dead endpoint never blocks a direct join
export const fetchTurn = async (url: string | undefined, get: typeof fetch = fetch, authHeader?: string): Promise<RTCIceServer[] | undefined> => {
  if (!url || !SAFE_ENDPOINT_RE.test(url)) return undefined;
  // AbortController + timer instead of AbortSignal.timeout (missing on slightly older browsers); the timer also covers reading the body
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await get(url, { signal: ctl.signal, ...(authHeader ? { headers: { 'X-Turn-Auth': authHeader } } : {}) });
    if (!r.ok) return undefined;
    const j: unknown = await r.json();
    const raw = Array.isArray(j) ? j : j && typeof j === 'object' && 'iceServers' in j ? j.iceServers : [];
    // same rule as turnFromEnv: a turn: entry without both credentials would make RTCPeerConnection throw
    const list = ([raw].flat() as RTCIceServer[]).slice(0, 16).filter((s) => {
      if (!s?.urls) return false;
      const us = [s.urls].flat();
      if (!us.length || us.length > 8 || !us.every((u) => typeof u === 'string' && ICE_URL_RE.test(u))) return false;
      if (s.username !== undefined && (typeof s.username !== 'string' || s.username.length > 512)) return false;
      if (s.credential !== undefined && (typeof s.credential !== 'string' || s.credential.length > 512)) return false;
      return Boolean((s.username && s.credential) || !us.some((u) => /^turns?:/i.test(u)));
    });
    return list.length ? list : undefined;
  } catch { return undefined; } finally { clearTimeout(timer); }
};
/**
 * At most `limit` sends on the way to one peer; the rest wait in order. A result with poses is larger than one frame,
 * the receiver takes such transfers one at a time per peer and refuses new ones once 64 wait ("too many pending
 * transfers"); a refused result came back only with a later heartbeat. `send` must not reject.
 */
export function perPeer<M>(send: (to: string, msg: M) => Promise<unknown>, limit = 16, dedupKey?: (msg: M) => string | null, maxQueue = 256) {
  const lines = new Map<string, { n: number; q: M[] }>();
  const pump = (to: string, l: { n: number; q: M[] }) => {
    while (l.n < limit && l.q.length) {
      l.n++;
      const item = l.q.shift()!;
      let p: Promise<unknown>;
      try { p = Promise.resolve(send(to, item)); } catch { p = Promise.resolve(); }
      const done = () => { l.n--; pump(to, l); };
      void p.then(done, done);
    }
  };
  return {
    send(to: string, msg: M) {
      let l = lines.get(to); if (!l) lines.set(to, l = { n: 0, q: [] });
      const key = dedupKey?.(msg);
      if (key) {
        const idx = l.q.findIndex((x) => dedupKey!(x) === key);
        if (idx >= 0) { l.q[idx] = msg; pump(to, l); return; }
      }
      if (l.q.length >= maxQueue) l.q.shift();
      l.q.push(msg); pump(to, l);
    },
    /** the peer left: what still waits for it is dropped */
    drop(to: string) { const l = lines.get(to); if (l) l.q.length = 0; lines.delete(to); },
  };
}

/** Per-peer sliding-window rate limiter to drop message floods from misbehaving peers. */
export function peerLimiter(maxCount: number, windowMs: number, now: () => number = () => Date.now()) {
  const buckets = new Map<string, number[]>();
  return {
    allow(peer: string): boolean {
      const t = now(), cutoff = t - windowMs;
      let ts = buckets.get(peer);
      if (!ts) buckets.set(peer, ts = []);
      while (ts.length && ts[0] <= cutoff) ts.shift();
      if (ts.length >= maxCount) return false;
      ts.push(t);
      return true;
    },
    drop(peer: string) { buckets.delete(peer); },
  };
}
const isBulk = (m: unknown): boolean => {
  const t = (m as { t?: unknown } | null)?.t;
  return t === 'done' || t === 'inputs';
};
const ctrlKey = (m: JsonValue): string | null => {
  const o = m as { t?: unknown; i?: unknown; offset?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  if (o.t === 'have') return typeof o.offset === 'number' ? `have:${o.offset}` : 'have';
  if (o.t === 'beat' || o.t === 'want') return String(o.t);
  return null;
};
const bulkKey = (m: JsonValue): string | null => {
  const o = m as { t?: unknown; i?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  if (o.t === 'done' && typeof o.i === 'number') return `done:${o.i}`;
  if (o.t === 'inputs') return 'inputs';
  return null;
};
/** Enforces pre-allocation byte caps on incoming WebRTC action transfers before Trystero buffers or parses JSON. */
export const allowWireBytes = (kind: 'ctrl' | 'bulk', byteLength: number, acceptLargeInputs = false): boolean => {
  if (!Number.isFinite(byteLength) || byteLength < 0) return false;
  if (kind === 'ctrl') return byteLength <= MAX_CTRL_WIRE_BYTES;
  return byteLength <= (acceptLargeInputs ? MAX_INPUTS_WIRE_BYTES : MAX_RESULT_WIRE_BYTES);
};

/** Per-peer inbound rate & byte gate: throttles `want`/`have` amplification floods and bounds >2 MB input frames while joining. */
export function createInboundGate(acceptLargeInputs: () => boolean = () => true, now: () => number = () => Date.now()) {
  const inCtrl = peerLimiter(120, 5000, now);
  const inBulk = peerLimiter(40, 5000, now);
  const inWant = peerLimiter(1, 10_000, now);
  const inHave = peerLimiter(4, 10_000, now);
  const inLarge = peerLimiter(4, 15_000, now);
  const allowKind = (peer: string, data: unknown) => {
    const t = (data as { t?: unknown } | null)?.t;
    if (t === 'want' && !inWant.allow(peer)) return false;
    if (t === 'have' && !inHave.allow(peer)) return false;
    return true;
  };
  return {
    allowBytes: (kind: 'ctrl' | 'bulk', byteLength: number, peer = 'inputs'): boolean => {
      const acceptLarge = kind === 'bulk' && acceptLargeInputs();
      if (!allowWireBytes(kind, byteLength, acceptLarge)) return false;
      return kind === 'ctrl' || byteLength <= MAX_RESULT_WIRE_BYTES || inLarge.allow(peer);
    },
    allowCtrl: (peer: string, data: unknown) => inCtrl.allow(peer) && allowKind(peer, data),
    allowBulk: (peer: string, data: unknown) => inBulk.allow(peer) && allowKind(peer, data),
    drop: (peer: string) => { inCtrl.drop(peer); inBulk.drop(peer); inWant.drop(peer); inHave.drop(peer); inLarge.drop(peer); },
  };
}

export const openRoom: OpenRoom = async (id, secret, on, opts) => {
  // Purge any legacy persistent Trystero IndexedDB identity and enforce ephemeral in-memory identity ('none') for GDPR zero-tracking.
  await clearUserIdentity('webdock-shared-campaign').catch(() => {});
  if (typeof indexedDB !== 'undefined') {
    try { indexedDB.deleteDatabase('trystero_identity_v1'); } catch { /* ignore restricted storage */ }
  }
  const loc = typeof location !== 'undefined' ? location : undefined;
  const turnUrl = turnEndpointFromEnv(import.meta.env, loc);
  const turnAuth = turnUrl ? await buildTurnAuth(id).catch(() => undefined) : undefined;
  const turnConfig = (await fetchTurn(turnUrl, fetch, turnAuth)) ?? TURN;
  const relays = relaysFromEnv(import.meta.env, loc);
  const room = joinRoom({
    appId: 'webdock-shared-campaign',
    identity: 'none',
    maxReceiveBytes: MAX_INPUTS_WIRE_BYTES,
    password: secret,
    relayConfig: { urls: relays, redundancy: relays.length },
    rtcConfig: { iceServers: STUN },
    turnConfig,
  }, id);
  // Split control plane ('m' kept for backwards compatibility with small control msgs) from bulk data ('d') so heartbeats/claims never stall behind multi-MB transfers.
  const ctrl = room.makeAction<JsonValue>('m');
  const bulk = room.makeAction<JsonValue>('d');
  const gate = createInboundGate(opts?.acceptLargeInputs);
  ctrl.onReceive(({ byteLength, peerId }) => gate.allowBytes('ctrl', byteLength, peerId));
  bulk.onReceive(({ byteLength, peerId }) => gate.allowBytes('bulk', byteLength, peerId));
  const onErr = (e: unknown) => on.error(e instanceof Error ? e.message : String(e));
  const outCtrl = perPeer<JsonValue>((to, msg) => ctrl.send(msg, { target: to }).catch(onErr), 16, ctrlKey);
  const outBulk = perPeer<JsonValue>((to, msg) => bulk.send(msg, { target: to }).catch(onErr), 4, bulkKey);
  ctrl.onMessage((data, ctx) => {
    if (!gate.allowCtrl(ctx.peerId, data)) return;
    on.message(ctx.peerId, data);
  });
  bulk.onMessage((data, ctx) => {
    if (!gate.allowBulk(ctx.peerId, data)) return;
    on.message(ctx.peerId, data);
  });
  room.onPeerJoin((ctx) => on.joined(ctx.peerId));
  room.onPeerLeave((ctx) => {
    outCtrl.drop(ctx.peerId); outBulk.drop(ctx.peerId);
    gate.drop(ctx.peerId);
    on.left(ctx.peerId);
  });
  room.onError((e) => on.error(e.message));
  const me = (await room.getSelf()).peerId;
  return {
    me,
    peers: () => Object.keys(room.getPeers()),
    send: (to, msg) => {
      const q = isBulk(msg) ? outBulk : outCtrl;
      for (const p of to ? [to] : Object.keys(room.getPeers())) q.send(p, msg as JsonValue);
    },
    leave: () => { void room.leave(); },
  };
};
