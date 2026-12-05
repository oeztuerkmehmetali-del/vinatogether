// Network side of a shared campaign: browsers that open the same link find each other through public relays
// (Trystero, Nostr strategy) and then talk directly over WebRTC. No server of ours is involved.
import { joinRoom, type JsonValue } from 'trystero';
import type { Transport } from './share';

export interface RoomEvents {
  message(from: string, msg: unknown): void;
  joined(peer: string): void;
  left(peer: string): void;
  error(text: string): void;
}
export interface Room extends Transport { leave(): void }
export type OpenRoom = (id: string, secret: string, on: RoomEvents) => Promise<Room>;

const ICE_URL_RE = /^(?:stuns?|turns?):[^\s]{1,500}$/i;
const SAFE_ENDPOINT_RE = /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$))/i;

// TURN relay for peers behind strict NAT / mobile carriers; baked in at build time by the deployer, phone users set nothing
export const turnFromEnv = (env: Record<string, string | undefined>) => {
  const urls = (env.VITE_TURN_URLS ?? '').split(',').map((u) => u.trim()).filter((u) => ICE_URL_RE.test(u));
  const { VITE_TURN_USERNAME: username, VITE_TURN_CREDENTIAL: credential } = env;
  // a turn: url without both credentials makes RTCPeerConnection throw, which would block direct joins too
  return urls.length && username && credential ? [{ urls, username, credential }] : undefined;
};
const TURN = turnFromEnv(import.meta.env);
// short-lived credentials (Cloudflare via a small Worker, Metered's credentials API): fetched per join; any failure
// falls back to the static TURN above so a dead endpoint never blocks a direct join
export const fetchTurn = async (url: string | undefined, get: typeof fetch = fetch): Promise<RTCIceServer[] | undefined> => {
  if (!url || !SAFE_ENDPOINT_RE.test(url)) return undefined;
  // AbortController + timer instead of AbortSignal.timeout (missing on slightly older browsers); the timer also covers reading the body
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await get(url, { signal: ctl.signal });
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
// explicit relays: the library default list includes wss://nostr-pub.wellorder.net (503) and relay.damus.io fails; these 5 (= library redundancy) opened 2026-11-24
const RELAYS = ['wss://relay.primal.net', 'wss://relay.snort.social', 'wss://nos.lol', 'wss://offchain.pub', 'wss://nostr.mom'];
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
  const o = m as { t?: unknown; i?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  if (o.t === 'beat' || o.t === 'have' || o.t === 'want') return String(o.t);
  return null;
};
const bulkKey = (m: JsonValue): string | null => {
  const o = m as { t?: unknown; i?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  if (o.t === 'done' && typeof o.i === 'number') return `done:${o.i}`;
  if (o.t === 'inputs') return 'inputs';
  return null;
};
export const openRoom: OpenRoom = async (id, secret, on) => {
  const turnConfig = (await fetchTurn(import.meta.env.VITE_TURN_ENDPOINT)) ?? TURN;
  const room = joinRoom({ appId: 'webdock-shared-campaign', password: secret, relayConfig: { urls: RELAYS }, turnConfig }, id);
  // Split control plane ('m' kept for backwards compatibility with small control msgs) from bulk data ('d') so heartbeats/claims never stall behind multi-MB transfers.
  const ctrl = room.makeAction<JsonValue>('m');
  const bulk = room.makeAction<JsonValue>('d');
  const onErr = (e: unknown) => on.error(e instanceof Error ? e.message : String(e));
  const outCtrl = perPeer<JsonValue>((to, msg) => ctrl.send(msg, { target: to }).catch(onErr), 16, ctrlKey);
  const outBulk = perPeer<JsonValue>((to, msg) => bulk.send(msg, { target: to }).catch(onErr), 4, bulkKey);
  const inCtrl = peerLimiter(120, 5000);
  const inBulk = peerLimiter(40, 5000);
  const inWant = peerLimiter(2, 5000);
  ctrl.onMessage((data, ctx) => {
    if (!inCtrl.allow(ctx.peerId)) return;
    if ((data as { t?: unknown } | null)?.t === 'want' && !inWant.allow(ctx.peerId)) return;
    on.message(ctx.peerId, data);
  });
  bulk.onMessage((data, ctx) => {
    if (!inBulk.allow(ctx.peerId)) return;
    if ((data as { t?: unknown } | null)?.t === 'want' && !inWant.allow(ctx.peerId)) return;
    on.message(ctx.peerId, data);
  });
  room.onPeerJoin((ctx) => on.joined(ctx.peerId));
  room.onPeerLeave((ctx) => {
    outCtrl.drop(ctx.peerId); outBulk.drop(ctx.peerId);
    inCtrl.drop(ctx.peerId); inBulk.drop(ctx.peerId); inWant.drop(ctx.peerId);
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
