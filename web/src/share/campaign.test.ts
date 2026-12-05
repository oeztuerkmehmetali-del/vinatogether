import { describe, expect, it } from 'vitest';
import { beat, claim, create, fail, finish, forget, hello, isPeerId, left, peerOutranks, receive, stuck, type Campaign, type Msg, type Out } from './campaign';

type R = string; // result payload: "<peer>:<ligand>"
interface Mail { from: string; to: string; msg: Msg<R> }

function rng(seed: number) { return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; }; }

/** A group of browsers joined by an unreliable network: messages arrive in any order, some never, some twice. */
function network(names: string[], ligands: number, seed: number, loss: number) {
  const rand = rng(seed);
  const copies = new Map(names.map((p) => [p, create<R>('camp', ligands)] as const));
  const online = new Set(names);
  const mail: Mail[] = [];
  const post = (from: string, out: Out<R>[]) => {
    for (const o of out) for (const to of o.to ? [o.to] : [...online].filter((p) => p !== from)) {
      if (rand() < loss) continue;
      mail.push({ from, to, msg: o.msg });
      if (rand() < 0.1) mail.push({ from, to, msg: o.msg });
    }
  };
  const deliver = (count = Infinity) => {
    while (mail.length && count-- > 0) {
      const [m] = mail.splice(Math.floor(rand() * mail.length), 1);
      if (online.has(m.to) && online.has(m.from)) post(m.to, receive(copies.get(m.to)!, m.from, m.msg).out);
    }
  };
  const beats = () => { for (const p of online) post(p, [{ to: null, msg: beat(copies.get(p)!, p) }]); };
  return { copies, online, post, deliver, beats, rand };
}

const winners = (c: Campaign<R>) => c.done.map((d) => d?.peer ?? null);

describe('shared campaign', () => {
  it('copies agree on every ligand after loss, reordering, repeats and a peer that leaves mid-ligand', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const names = ['d', 'b', 'a', 'c'];
      const net = network(names, 40, seed, 0.3);
      const docked = new Map<number, string[]>(); // who really docked each ligand
      const busy = new Map<string, number>();
      for (let round = 0; round < 400 && [...net.online].some((p) => left(net.copies.get(p)!)); round++) {
        if (round === 20) { net.online.delete('a'); busy.delete('a'); } // tab closed while docking
        for (const p of net.online) {
          const c = net.copies.get(p)!;
          if (!busy.has(p)) { const k = claim(c, p, net.online); net.post(p, k.out); if (k.i !== null) busy.set(p, k.i); }
          else if (net.rand() < 0.5) {
            const i = busy.get(p)!; busy.delete(p);
            docked.set(i, [...(docked.get(i) ?? []), p]);
            net.post(p, finish(c, p, i, `${p}:${i}`));
          }
        }
        net.deliver(Math.floor(net.rand() * 30));
        if (round % 5 === 0) net.beats();
      }
      // quiet network: heartbeats alone repair what was lost
      for (let k = 0; k < 20; k++) { net.beats(); net.deliver(); }
      const live = [...net.online].map((p) => net.copies.get(p)!);
      expect(live.every((c) => left(c) === 0)).toBe(true);
      for (const c of live) expect(winners(c)).toEqual(winners(live[0]));
      // the kept result is a real one, from the hash-winning peer among those that reached the survivors
      live[0].done.forEach((d, i) => {
        expect(docked.get(i)).toContain(d!.peer);
        expect(d!.result).toBe(`${d!.peer}:${i}`);
        const eligible = [...docked.get(i)!].filter((p) => p !== 'a' || d!.peer === 'a');
        const expectedWinner = eligible.reduce((best, p) => (peerOutranks('camp', i, p, best) ? p : best));
        expect(d!.peer).toBe(expectedWinner);
      });
    }
  });

  it('finishing a ligand myself does not replace a result already held from a higher-ranked peer', () => {
    const c = create<R>('camp', 1);
    const [winner, loser] = peerOutranks('camp', 0, 'a', 'z') ? ['a', 'z'] : ['z', 'a'];
    receive(c, winner, { t: 'done', id: 'camp', i: 0, peer: winner, result: `${winner}:0` });
    finish(c, loser, 0, `${loser}:0`);
    expect(c.done[0]).toEqual({ peer: winner, result: `${winner}:0` });
  });

  it('rejects non-alphanumeric peer IDs and prevents lexicographic spoofing via "0"', () => {
    expect(isPeerId('-')).toBe(false);
    expect(isPeerId('peer_1')).toBe(false);
    expect(isPeerId('Peer01')).toBe(true);
    // Across 50 ligands, peer "0" cannot systematically beat honest peer "zzzzzzzzzzzzzzzzzzzz"
    let zeroWins = 0;
    for (let i = 0; i < 50; i++) if (peerOutranks('camp', i, '0', 'zzzzzzzzzzzzzzzzzzzz')) zeroWins++;
    expect(zeroWins).toBeGreaterThan(5);
    expect(zeroWins).toBeLessThan(45);
    // forget() prunes disconnected peer work and failure state
    const c = create<R>('camp', 2);
    receive(c, 'p1', { t: 'claim', id: 'camp', peer: 'p1', n: 1, i: 0 });
    receive(c, 'p1', { t: 'failed', id: 'camp', peer: 'p1', list: [1] });
    forget(c, 'p1');
    expect(c.work['p1']).toBeUndefined();
    expect(c.failed['p1']).toBeUndefined();
  });

  it('a member far behind is brought up in limited steps, not with every result at once', () => {
    const full = create<R>('camp', 100), empty = create<R>('camp', 100);
    for (let i = 0; i < 100; i++) finish(full, 'a', i, `a:${i}`);
    let rounds = 0;
    for (; left(empty); rounds++) {
      const [have] = receive(empty, 'a', beat(full, 'b')).out; // heartbeat: the copies differ
      const answer = receive(full, 'z', have.msg).out;
      expect(answer.length).toBeLessThanOrEqual(32);
      for (const o of answer) receive(empty, 'a', o.msg);
    }
    expect(rounds).toBe(4);
    expect(winners(empty)).toEqual(winners(full));
  });

  it('a late joiner with an empty copy catches up from any one member, and gives back what only it has', () => {
    const old = create<R>('camp', 3), fresh = create<R>('camp', 3);
    finish(old, 'a', 0, 'a:0'); finish(old, 'a', 2, 'a:2');
    finish(fresh, 'z', 1, 'z:1');
    const pump = (start: Array<{ from: string; to: string; out: Out<R>[] }>) => {
      const q = start.flatMap((s) => s.out.map((o) => ({ from: s.from, to: s.to, msg: o.msg })));
      while (q.length) { const m = q.shift()!; const c = m.to === 'a' ? old : fresh; q.push(...receive(c, m.from, m.msg).out.map((o) => ({ from: m.to, to: m.from, msg: o.msg }))); }
    };
    pump([{ from: 'a', to: 'z', out: hello(old, 'a', 'z') }, { from: 'z', to: 'a', out: hello(fresh, 'z', 'a') }]);
    expect(winners(fresh)).toEqual(['a', 'z', 'a']);
    expect(winners(old)).toEqual(['a', 'z', 'a']);
  });

  it('skips ligands a connected peer is docking, takes them over when that peer is gone or nothing else is open', () => {
    const c = create<R>('camp', 3);
    receive(c, 'a', { t: 'claim', id: 'camp', peer: 'a', n: 1, i: 0 });
    finish(c, 'me', 1, 'me:1');
    expect(claim(c, 'me', ['me', 'a']).i).toBe(2);
    finish(c, 'me', 2, 'me:2');
    expect(claim(c, 'me', ['me', 'a']).i).toBe(0); // only a's ligand is open: do it too rather than wait on a hung tab
    const d = create<R>('camp', 2);
    receive(d, 'a', { t: 'claim', id: 'camp', peer: 'a', n: 1, i: 0 });
    receive(d, 'b', { t: 'claim', id: 'camp', peer: 'b', n: 1, i: 1 });
    expect(claim(d, 'me', ['me', 'b']).i).toBe(0); // a is offline, b is not
    finish(d, 'me', 0, 'me:0'); finish(d, 'me', 1, 'me:1');
    expect(claim(d, 'me', ['me']).i).toBeNull();
  });

  it('ignores messages for another campaign, claims made in another name, bad indices and refused payloads', () => {
    const c = create<R>('camp', 2);
    const bad: Msg<R>[] = [
      { t: 'done', id: 'other', i: 0, peer: 'a', result: 'a:0' },
      { t: 'done', id: 'camp', i: 2, peer: 'a', result: 'a:2' },
      { t: 'done', id: 'camp', i: -1, peer: 'a', result: 'x' },
      { t: 'done', id: 'camp', i: 0, peer: 'a', result: 'refused' },
      { t: 'claim', id: 'camp', peer: 'b', n: 5, i: 0 },
      { t: 'claim', id: 'camp', peer: 'a', n: 5, i: 9 },
    ];
    for (const m of bad) expect(receive(c, 'a', m, (_i, r) => r !== 'refused')).toEqual({ changed: [], out: [] });
    expect(left(c)).toBe(2);
    expect(c.work).toEqual({});
    // an old announcement arriving late does not undo a newer one
    receive(c, 'a', { t: 'claim', id: 'camp', peer: 'a', n: 7, i: 1 });
    receive(c, 'a', { t: 'claim', id: 'camp', peer: 'a', n: 6, i: 0 });
    expect(c.work.a.i).toBe(1);
  });

  it('a ligand is stuck only when I and every connected peer failed it; a later result ends it; forged or malformed failures are ignored', () => {
    const a = create<R>('camp', 2), b = create<R>('camp', 2);
    receive(a, 'b', fail(b, 'b', 0)[0].msg);
    expect(stuck(a, 'a', ['b'])).toEqual([]); // I have not failed it
    receive(b, 'a', fail(a, 'a', 0)[0].msg);
    expect(stuck(a, 'a', ['b'])).toEqual([0]);
    expect(left(a)).toBe(2);
    expect(stuck(a, 'a', ['b', 'c'])).toEqual([]); // c has not reported a failure
    expect(stuck(a, 'a', [])).toEqual([0]); // a peer that left no longer counts
    receive(a, 'b', { t: 'done', id: 'camp', i: 0, peer: 'b', result: 'b:0' });
    expect(stuck(a, 'a', ['b'])).toEqual([]);
    expect(left(a)).toBe(1);
    const c = create<R>('camp', 2);
    for (const m of [{ t: 'failed', id: 'camp', peer: 'z', list: [1] }, { t: 'failed', id: 'other', peer: 'x', list: [1] }, { t: 'failed', id: 'camp', peer: 'x', list: 'no' }, { t: 'beat', id: 'camp', digest: '', failed: [7, -1, 1.5, 'q'] }] as unknown as Msg<R>[]) receive(c, 'x', m);
    expect(Object.values(c.failed).flat()).toEqual([]);
  });

  it('a failure reaches a peer that connected later, or missed the message, by hello and by heartbeat', () => {
    const a = create<R>('camp', 3), late = create<R>('camp', 3), missed = create<R>('camp', 3);
    fail(a, 'a', 2);
    for (const o of hello(a, 'a', 'late')) receive(late, 'a', o.msg);
    expect(late.failed.a).toEqual([2]);
    receive(missed, 'a', beat(a, 'a'));
    expect(missed.failed.a).toEqual([2]);
  });
});
