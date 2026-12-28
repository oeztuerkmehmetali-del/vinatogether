// Shared campaign: every browser holds a full copy of the ligand list and the copies converge by merging.
// There is no master. This file is the agreement logic only (no network, no clock): messages in, messages out.
//
// Rules that make the copies agree whatever the order, loss or repetition of messages:
// - a finished ligand is never unfinished again; of two results for one ligand, the better 2.0 kcal/mol affinity
//   tier wins (preventing 0-effort clashes from overwriting docked hits), and ties inside the same tier are broken
//   by a deterministic FNV-1a hash of (campaignId, ligandIndex, author/peer) (then signature) so no peer id can
//   systematically outrank others
// - a claim ("peer P is docking ligand i") is only a hint to avoid double work; it counts while P is connected
// - heartbeats carry a digest of the finished list; two copies that differ exchange what the other lacks
// - a failure ("peer P could not dock ligand i") is per peer and only grows; each peer's whole list rides on its own
//   heartbeat, so a missed message or a late joiner still learns it. A ligand is stuck when I and every connected peer failed it.

export interface Done<R> { peer: string; author?: string; pub?: string; sig?: string; tier?: number; result: R }
export interface Campaign<R> {
  id: string;
  done: (Done<R> | null)[];
  /** what each peer says it is docking; `n` orders a peer's own announcements. `i` = its latest claim, `also` = its other open ones (a computer that searches on the GPU and the CPU at once has up to two) */
  work: Record<string, { n: number; i: number | null; also?: readonly number[] }>;
  /** ligands each peer says it could not dock */
  failed: Record<string, number[]>;
}

export type Msg<R> =
  | { t: 'beat'; id: string; digest: string; failed?: number[] }
  | { t: 'have'; id: string; peers: (string | null)[]; sigs?: (string | null)[]; tiers?: (number | null)[]; offset?: number }
  | { t: 'claim'; id: string; peer: string; n: number; i: number | null; also?: readonly number[] }
  | { t: 'failed'; id: string; peer: string; list: number[] }
  | { t: 'done'; id: string; i: number; peer: string; author?: string; pub?: string; sig?: string; result: R };
/** Maximum ligands per `have` frame (~120 KB worst-case with ECDSA signatures, safely under MAX_CTRL_WIRE_BYTES = 256 KB). */
export const HAVE_CHUNK = 1000;
const haveCursor = new WeakMap<Campaign<unknown>, number>();
/** `to: null` = every connected peer */
export interface Out<R> { to: string | null; msg: Msg<R> }

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']);
export const isPeerId = (p: unknown): p is string =>
  typeof p === 'string' && /^[A-Za-z0-9]{1,64}$/.test(p) && !PROTO_KEYS.has(p);

export const create = <R>(id: string, ligands: number): Campaign<R> => ({
  id,
  done: Array<Done<R> | null>(ligands).fill(null),
  work: Object.create(null) as Campaign<R>['work'],
  failed: Object.create(null) as Campaign<R>['failed'],
});

function fnv(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x01000193);
  return h >>> 0;
}

/** Coarse 2.0 kcal/mol Vina affinity bucket (0 for untyped test payloads): prevents 0-effort solvent/clash Sybils from overwriting docked hits while keeping honest peers unbiased inside the same tier. */
export function resultTier(r: unknown): number {
  if (!r || typeof r !== 'object') return 0;
  const poses = (r as { poses?: unknown }).poses;
  if (!Array.isArray(poses) || !poses.length || !poses[0] || typeof poses[0] !== 'object') return 0;
  const aff = (poses[0] as { affinity?: unknown }).affinity;
  return typeof aff === 'number' && Number.isFinite(aff) ? Math.max(-5000, Math.min(5000, Math.floor(aff / 2.0))) : 0;
}

export const rankKey = <R>(d: Pick<Done<R>, 'peer' | 'author'>): string => d.author ?? d.peer;
const winners = <R>(c: Campaign<R>) => c.done.map((d) => (d ? rankKey(d) : null));
const winnerSigs = <R>(c: Campaign<R>) => c.done.map((d) => d?.sig ?? null);
const winnerTiers = <R>(c: Campaign<R>) => c.done.map((d) => (d ? (d.tier ?? resultTier(d.result)) : null));
function makeHave<R>(c: Campaign<R>): Msg<R> {
  const n = c.done.length;
  if (n <= HAVE_CHUNK) return { t: 'have', id: c.id, peers: winners(c), sigs: winnerSigs(c), tiers: winnerTiers(c) };
  const pages = Math.ceil(n / HAVE_CHUNK);
  const page = (haveCursor.get(c as Campaign<unknown>) ?? 0) % pages;
  haveCursor.set(c as Campaign<unknown>, (page + 1) % pages);
  const offset = page * HAVE_CHUNK;
  const end = Math.min(n, offset + HAVE_CHUNK);
  const slice = c.done.slice(offset, end);
  return {
    t: 'have', id: c.id, offset,
    peers: slice.map((d) => (d ? rankKey(d) : null)),
    sigs: slice.map((d) => d?.sig ?? null),
    tiers: slice.map((d) => (d ? (d.tier ?? resultTier(d.result)) : null)),
  };
}
const digest = <R>(c: Campaign<R>) => {
  const s = c.done.map((d) => (d ? `${d.tier ?? resultTier(d.result)}:${rankKey(d)}:${d.sig ?? ''}` : '')).join(',');
  return `${fnv(s, 0x811c9dc5).toString(16)}_${fnv(s, 0x9e3779b9).toString(16)}`;
};

/** Deterministic hash tie-break per (campaign, ligand, peer/author) so no peer ID can systematically outrank others. */
export function peerOutranks(id: string, i: number, a: string, b: string): boolean {
  if (a === b) return false;
  const ha = fnv(`${id}:${i}:${a}`), hb = fnv(`${id}:${i}:${b}`);
  return ha !== hb ? ha < hb : a < b;
}

export function entryOutranks<R>(id: string, i: number, a: Pick<Done<R>, 'peer' | 'author' | 'sig' | 'tier'> & { result?: unknown }, b: Pick<Done<R>, 'peer' | 'author' | 'sig' | 'tier'> & { result?: unknown }): boolean {
  const ta = a.tier ?? resultTier(a.result), tb = b.tier ?? resultTier(b.result);
  if (ta !== tb) return ta < tb;
  const ra = rankKey(a), rb = rankKey(b);
  if (ra !== rb) return peerOutranks(id, i, ra, rb);
  const sa = a.sig ?? '', sb = b.sig ?? '';
  return sa !== sb && sa < sb;
}

/** Purges squatted/evicted author entries from `done` so honest results converge cleanly without gossip storms. */
export function evictAuthor<R>(c: Campaign<R>, evictedAuthor: string, peer?: string, replacementAuthor?: string): number[] {
  const cleared: number[] = [];
  for (let k = 0; k < c.done.length; k++) {
    const d = c.done[k];
    if (!d) continue;
    if (d.author === evictedAuthor || (peer && replacementAuthor && d.peer === peer && d.author !== replacementAuthor)) {
      c.done[k] = null;
      cleared.push(k);
    }
  }
  return cleared;
}

function put<R>(c: Campaign<R>, i: number, d: Done<R>): boolean {
  const cur = c.done[i];
  if (cur && (entryOutranks(c.id, i, cur, d) || (rankKey(cur) === rankKey(d) && (cur.sig ?? '') === (d.sig ?? '')))) return false;
  c.done[i] = d;
  return true;
}

/** Drops disconnected peer's transient claim/failure entries to bound memory under reconnect churn. */
export function forget<R>(c: Campaign<R>, peer: string): void {
  delete c.work[peer];
  delete c.failed[peer];
}

export const beat = <R>(c: Campaign<R>, me: string): Msg<R> => ({ t: 'beat', id: c.id, digest: digest(c), failed: c.failed[me] ?? [] });

/** What I am docking and what I failed, for a peer that cannot have seen it (it connected, or loaded the inputs, after I said it). */
export function hint<R>(c: Campaign<R>, me: string, to: string): Out<R>[] {
  const w = c.work[me], list = c.failed[me];
  return [...(w ? [{ to, msg: { t: 'claim', id: c.id, peer: me, ...w } as Msg<R> }] : []), ...(list?.length ? [{ to, msg: { t: 'failed', id: c.id, peer: me, list } as Msg<R> }] : [])];
}

/** What to tell a peer that has just connected: my hint, and which results I hold, so it sends at once what I lack. */
export const hello = <R>(c: Campaign<R>, me: string, to: string): Out<R>[] => [...hint(c, me, to), { to, msg: makeHave(c) }];

/**
 * Applies a message from a connected peer. `ok` checks a result payload (it comes from another machine).
 * Returns the ligands whose kept result changed and the messages to send back.
 */
export function receive<R>(c: Campaign<R>, from: string, m: Msg<R>, ok: (i: number, r: R) => boolean = () => true, tierOf?: (i: number, r: R) => number): { changed: number[]; out: Out<R>[] } {
  const none = { changed: [], out: [] };
  if (!m || typeof m !== 'object' || m.id !== c.id || !isPeerId(from)) return none;
  const index = (i: unknown): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < c.done.length;
  const learn = (peer: string, list: unknown) => {
    if (!Array.isArray(list) || list.length > c.done.length) return;
    const known = c.failed[peer] ??= [], seen = new Set(known);
    for (const i of list) if (index(i) && !seen.has(i)) { seen.add(i); known.push(i); }
  };
  switch (m.t) {
    case 'beat':
      if (typeof m.digest !== 'string' || m.digest.length > 32) return none;
      learn(from, m.failed);
      return m.digest === digest(c) ? none : { changed: [], out: [{ to: from, msg: makeHave(c) }] };
    case 'have': {
      // send every result the other copy lacks, or holds from a peer/signature that loses against mine
      const offset = m.offset ?? 0;
      if (!Number.isInteger(offset) || offset < 0 || offset > c.done.length) return none;
      if (!Array.isArray(m.peers) || offset + m.peers.length > c.done.length) return none;
      if (m.sigs !== undefined && (!Array.isArray(m.sigs) || m.sigs.length !== m.peers.length)) return none;
      if (m.tiers !== undefined && (!Array.isArray(m.tiers) || m.tiers.length !== m.peers.length)) return none;
      // at most 32 per answer, from a random start: a joiner is asked by every member at once and each result carries
      // full poses, so unlimited answers multiply with the group size; the next heartbeat fetches the rest
      const end = m.offset === undefined ? c.done.length : offset + m.peers.length;
      const miss: number[] = [];
      for (let i = offset; i < end; i++) {
        const d = c.done[i];
        if (!d) continue;
        const k = i - offset;
        const p = m.peers[k];
        if (!isPeerId(p)) { miss.push(i); continue; }
        const s = typeof m.sigs?.[k] === 'string' ? m.sigs[k]! : '';
        const tr = typeof m.tiers?.[k] === 'number' && Number.isFinite(m.tiers[k]!) ? Math.trunc(m.tiers[k]!) : (d.tier ?? resultTier(d.result));
        if (entryOutranks(c.id, i, d, { peer: p, author: p, sig: s, tier: tr })) miss.push(i);
      }
      const at = Math.floor(Math.random() * miss.length);
      return { changed: [], out: [...miss.slice(at), ...miss.slice(0, at)].slice(0, 32).map((i) => ({ to: from, msg: { t: 'done', id: c.id, i, ...c.done[i]! } })) };
    }
    case 'claim': {
      // a peer speaks only for itself; an older announcement never replaces a newer one
      if (m.peer !== from || !Number.isSafeInteger(m.n) || m.n < 0 || !(m.i === null || index(m.i)) || (m.also !== undefined && (!Array.isArray(m.also) || m.also.length > 64))) return none;
      const also = m.also ? [...new Set(m.also.filter((x) => index(x) && x !== m.i))] : undefined; // a peer on an older version ignores it: its copy only lacks the hints
      if (!c.work[from] || c.work[from].n < m.n) c.work[from] = { n: m.n, i: m.i, ...(also?.length && { also }) };
      return none;
    }
    case 'failed':
      if (m.peer === from) learn(from, m.list); // a peer speaks only for itself
      return none;
    case 'done': {
      if (!index(m.i) || !isPeerId(m.peer) || (m.author !== undefined && !isPeerId(m.author)) || !ok(m.i, m.result)) return none;
      const tr = tierOf ? tierOf(m.i, m.result) : resultTier(m.result);
      return put(c, m.i, {
        peer: m.peer,
        ...(m.author !== undefined && { author: m.author }),
        ...(typeof m.pub === 'string' && m.pub.length <= 256 && { pub: m.pub }),
        ...(typeof m.sig === 'string' && m.sig.length <= 256 && { sig: m.sig }),
        ...(tr !== 0 && { tier: tr }),
        result: m.result,
      }) ? { changed: [m.i], out: [] } : none;
    }
    default:
      return none;
  }
}

/**
 * Picks my next ligand and announces it; `i: null` = nothing left for me now. `alive` = peers connected right now.
 * Each peer walks the list in its own order so two idle peers rarely pick the same ligand. When every open
 * ligand is claimed by someone else I take one of those too: a hung or throttled tab must not stall the campaign,
 * and a double result is harmless. `skip` = ligands I cannot dock (my attempt failed); others may still do them.
 * `also` = ligands I am docking on my other lane right now: told to the peers as claimed, and never picked again while open.
 */
export function claim<R>(c: Campaign<R>, me: string, alive: Iterable<string>, skip?: ReadonlySet<number>, also: readonly number[] = []): { i: number | null; out: Out<R>[] } {
  const live = new Set(alive);
  const taken = new Set<number>();
  for (const [p, w] of Object.entries(c.work)) if (p !== me && live.has(p)) { if (w.i !== null) taken.add(w.i); for (const x of w.also ?? []) taken.add(x); }
  const open = c.done.flatMap((d, i) => (d || skip?.has(i) ? [] : [i]));
  const free = open.filter((i) => !taken.has(i));
  const pool = free.length ? free : open;
  const i = pool.length ? pool.reduce((a, b) => (fnv(`${me}:${b}`) < fnv(`${me}:${a}`) ? b : a)) : null;
  // shortcut: n continues from the wall clock so a reloaded tab outranks its own old announcements; a peer whose clock jumps back stays "busy" for others until it reconnects
  const n = Math.max(Date.now(), (c.work[me]?.n ?? 0) + 1);
  also = [...also].filter((x) => x !== i);
  c.work[me] = { n, i, ...(also.length && { also }) };
  return { i, out: [{ to: null, msg: { t: 'claim', id: c.id, peer: me, n, i, ...(also.length && { also }) } }] };
}

/** Records my finished ligand and tells everyone. */
export function finish<R>(c: Campaign<R>, me: string, i: number, result: R, auth?: { author: string; pub: string; sig: string }): Out<R>[] {
  const tr = resultTier(result);
  const entry: Done<R> = { peer: me, ...(auth ?? {}), ...(tr !== 0 && { tier: tr }), result };
  put(c, i, entry);
  return [{ to: null, msg: { t: 'done', id: c.id, i, ...entry } }];
}

export const left = <R>(c: Campaign<R>): number => c.done.filter((d) => !d).length;

/** Records that I could not dock ligand `i` and tells everyone (my whole list, so a repeat or reorder changes nothing). */
export function fail<R>(c: Campaign<R>, me: string, i: number): Out<R>[] {
  const list = c.failed[me] ??= [];
  if (!list.includes(i)) list.push(i);
  return [{ to: null, msg: { t: 'failed', id: c.id, peer: me, list } }];
}

/** Open ligands that I and every peer in `alive` failed; a peer that left no longer counts, a result ends it. */
export const stuck = <R>(c: Campaign<R>, me: string, alive: Iterable<string>): number[] => {
  const others = [...alive].filter((p) => p !== me);
  return (c.failed[me] ?? []).filter((i) => !c.done[i] && others.every((p) => c.failed[p]?.includes(i))).sort((a, b) => a - b);
};
