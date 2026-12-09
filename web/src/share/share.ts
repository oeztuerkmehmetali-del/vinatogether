// One browser's side of a shared campaign: ties joining (join.ts) and list agreement (campaign.ts) to a transport.
// The transport is an interface so the whole exchange is tested without a network (share.test.ts).
import * as C from './campaign';
import { ask, receive as joinReceive, type Join, type JoinMsg } from './join';
import type { RoomSigner } from './sign';

export interface Transport {
  me: string;
  /** peers connected right now */
  peers(): string[];
  /** `to: null` = every connected peer */
  send(to: string | null, msg: unknown): void;
}
export interface Hooks<R> {
  /** Verified inputs have arrived (a browser that opened the link): load them and return the number of ligands. */
  ready(text: string): number;
  /** Checks a result that came from another machine. */
  ok(i: number, r: R): boolean;
  /** Optional canonical affinity tier (2.0 kcal/mol buckets) computed from locally verified coordinates, preventing +/-0.50 kcal/mol tier-boundary gaming. */
  tier?(i: number, r: R): number;
  /** The kept result of ligand `i` changed. */
  result(i: number): void;
}

export interface Share<R> {
  /** null until the inputs are loaded */
  readonly campaign: C.Campaign<R> | null;
  peerJoined(peer: string): void;
  peerLeft(peer?: string): void;
  /** Call every few seconds: heartbeat, and after `patience` ticks without the inputs the next peer is asked. */
  tick(patience?: number): void;
  message(from: string, m: unknown): Promise<void>;
  /** My next ligand, announced to the others; null = nothing left for me. `skip` = ligands my own attempt failed on; `also` = ligands my other lane is docking now. */
  next(skip?: ReadonlySet<number>, also?: readonly number[]): number | null;
  finish(i: number, result: R): void | Promise<void>;
  /** This computer could not dock ligand `i`; told to the others. */
  fail(i: number): void;
  /** Open ligands that this computer and every connected peer have failed. */
  stuck(): number[];
}

/** `ligands` = list length when this browser already holds the inputs (the creator), null when it opened the link. */
export function share<R>(t: Transport, j: Join, ligands: number | null, h: Hooks<R>, signer?: RoomSigner): Share<R> {
  let c: C.Campaign<R> | null = ligands === null ? null : C.create<R>(j.id, ligands);
  let waited = 0;
  const bad = new Set<string>(); // peers whose inputs passed the hash but ready() refused
  const post = (out: { to: string | null; msg: unknown }[]) => { for (const o of out) t.send(o.to, o.msg); };
  const askNow = (timedOut = false) => { const out = ask(j, t.peers(), timedOut); if (out.length) waited = 0; post(out); };
  return {
    get campaign() { return c; },
    peerJoined(peer: string) { askNow(); if (c) post(C.hello(c, t.me, peer)); },
    peerLeft(peer?: string) { if (peer) bad.delete(peer); if (c && peer) C.forget(c, peer); askNow(); },
    // patience 3 (15 s at the panel's 5 s tick): a request sent while the connection was still settling can be lost
    tick(patience = 3) { askNow(++waited >= patience); if (c) post([{ to: null, msg: C.beat(c, t.me) }]); },
    async message(from: string, m: unknown) {
      const kind = (m as { t?: unknown } | null)?.t;
      if (kind === 'want' || kind === 'inputs') {
        const r = await joinReceive(j, from, m as JoinMsg, t.peers());
        post(r.out);
        if (r.ready) {
          try { c = C.create<R>(j.id, h.ready(j.text!)); } catch (e) {
            // unusable inputs: forget them and ask another peer (unless ready() deliberately left the room); the error still reaches the caller
            bad.add(from); j.text = null; j.tried = [...bad];
            const aborted = e instanceof Error && /^not joined:/i.test(e.message);
            if (!aborted && t.peers().some((p) => !bad.has(p))) askNow(); // all tried: wait for the timer
            throw e;
          }
          for (const p of t.peers()) post(C.hello(c, t.me, p));
        }
        return;
      }
      if (!c) return; // inputs not loaded yet: the next heartbeat brings what was missed
      let preVerifiedTier: number | undefined;
      let preVerified = false;
      if (kind === 'done' && signer) {
        const dm = m as C.Msg<R> & { t: 'done' };
        if (!Number.isInteger(dm.i) || dm.i < 0 || dm.i >= c.done.length || typeof dm.author !== 'string') return;
        // Validate physics/payload BEFORE ECDSA author registration or eviction so forged bogus frames cannot consume author slots
        if (!h.ok(dm.i, dm.result)) return;
        preVerified = true;
        preVerifiedTier = h.tier ? h.tier(dm.i, dm.result) : C.resultTier(dm.result);
        const cur = c.done[dm.i];
        // Allow direct peers whose ID was previously squatted to enter verifyDone so eviction runs before tie-break comparison
        const mayEvictSquat = from === dm.peer && c.done.some((d) => d?.peer === dm.peer && d.author !== dm.author);
        // Drop redundant or losing tie-break submissions in O(1) before running canonicalJson + SHA-256 + ECDSA on 2 MB payloads
        if (!mayEvictSquat && cur && !C.entryOutranks(c.id, dm.i, { peer: dm.peer, author: dm.author, sig: dm.sig, tier: preVerifiedTier, result: dm.result }, cur)) return;
        let evictedAny = false;
        const okSig = await signer.verifyDone(
          from,
          c.id,
          dm,
          (evictedAuthor, peer, replacementAuthor) => {
            if (c && C.evictAuthor(c, evictedAuthor, peer, replacementAuthor).length) evictedAny = true;
          },
          () => {
            const active = new Set<string>();
            if (c) for (const d of c.done) if (d?.author) active.add(d.author);
            return active;
          },
        );
        if (!okSig) return;
        if (evictedAny && c) for (const p of t.peers()) post([{ to: p, msg: C.beat(c, t.me) }]);
      }
      const r = C.receive(c, from, m as C.Msg<R>, preVerified ? () => true : h.ok, preVerified ? () => preVerifiedTier! : h.tier);
      post(r.out);
      // a `have` means the sender holds the inputs now; its earlier claim/failure messages may have reached me before I did
      if (kind === 'have') post(C.hint(c, t.me, from));
      r.changed.forEach(h.result);
    },
    next(skip?: ReadonlySet<number>, also?: readonly number[]): number | null {
      if (!c) return null;
      const r = C.claim(c, t.me, t.peers(), skip, also);
      post(r.out);
      return r.i;
    },
    finish(i: number, result: R): void | Promise<void> {
      if (!c) return;
      if (!signer) { post(C.finish(c, t.me, i, result)); h.result(i); return; }
      const camp = c;
      return signer.signDone(camp.id, i, t.me, result).then((auth) => {
        if (c !== camp) return;
        post(C.finish(camp, t.me, i, result, auth));
        h.result(i);
      });
    },
    fail(i: number) { if (c) post(C.fail(c, t.me, i)); },
    stuck: () => (c ? C.stuck(c, t.me, t.peers()) : []),
  };
}
