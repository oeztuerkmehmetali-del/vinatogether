import { describe, expect, it } from 'vitest';
import { guest, host } from './join';
import { share, type Share, type Transport } from './share';

type R = string;

/** Browsers on an in-memory network; messages are delivered in order by `settle`. */
function world() {
  const nodes = new Map<string, Share<R>>();
  const mail: { from: string; to: string; msg: unknown }[] = [];
  const loaded: Record<string, string> = {};
  const transport = (me: string): Transport => ({
    me,
    peers: () => [...nodes.keys()].filter((p) => p !== me),
    send: (to, msg) => { for (const p of to ? [to] : [...nodes.keys()].filter((q) => q !== me)) mail.push({ from: me, to: p, msg: structuredClone(msg) }); },
  });
  const hooks = (me: string) => ({ ready: (text: string) => { loaded[me] = text; return Number(text.split(':')[1]); }, ok: (_i: number, r: R) => typeof r === 'string', result: () => {} });
  const settle = async () => { while (mail.length) { const m = mail.shift()!; await nodes.get(m.to)?.message(m.from, m.msg); } };
  const connect = (me: string, s: Share<R>) => { for (const [p, o] of nodes) { o.peerJoined(me); s.peerJoined(p); } nodes.set(me, s); for (const [p, o] of nodes) if (p !== me) { o.peerJoined(me); s.peerJoined(p); } };
  return { nodes, loaded, transport, hooks, settle, connect };
}

describe('shared campaign, one browser to another', () => {
  it('a browser that opens the link mid-run loads the inputs, receives finished results and the group finishes every ligand once', async () => {
    const w = world();
    const inputs = 'ligands:6';
    const jh = await host(inputs);
    const h = share<R>(w.transport('h'), jh, 6, w.hooks('h'));
    w.connect('h', h);
    // the creator docks two ligands alone
    for (let k = 0; k < 2; k++) h.finish(h.next()!, 'h');
    // a second browser opens the link
    const g = share<R>(w.transport('g'), guest(jh.id), null, w.hooks('g'));
    expect(g.next()).toBeNull(); // nothing to dock before the inputs are in
    w.connect('g', g);
    await w.settle();
    expect(w.loaded.g).toBe(inputs);
    h.tick(); g.tick();
    await w.settle();
    expect(g.campaign!.done.filter(Boolean).length).toBe(2); // caught up with what was finished before it joined
    // both dock until nothing is left; a ligand g cannot dock is left to h
    const skip = new Set<number>();
    for (let guard = 0; guard < 20; guard++) {
      const gi = g.next(skip), hi = h.next();
      if (gi === null && hi === null) break;
      if (gi !== null) { if (gi === 5) skip.add(5); else g.finish(gi, 'g'); }
      if (hi !== null) h.finish(hi, 'h');
      await w.settle();
    }
    h.tick(); g.tick();
    await w.settle();
    const kept = (s: Share<R>) => s.campaign!.done.map((d) => d && `${d.peer}:${d.result}`);
    expect(kept(h).every(Boolean)).toBe(true);
    expect(kept(g)).toEqual(kept(h));
    expect(kept(h)[5]).toBe('h:h');
  });

  it('a result that fails the check is not kept', async () => {
    const w = world();
    const jh = await host('ligands:2');
    const h = share<R>(w.transport('h'), jh, 2, w.hooks('h'));
    w.connect('h', h);
    await h.message('x', { t: 'done', id: jh.id, i: 0, peer: 'x', result: 42 });
    expect(h.campaign!.done[0]).toBeNull();
  });

  it('a joiner that loaded the inputs after the creator announced its claim still learns the claim and failures', async () => {
    const w = world();
    const jh = await host('ligands:4');
    const h = share<R>(w.transport('h'), jh, 4, w.hooks('h'));
    w.connect('h', h);
    const mine = h.next()!;
    h.fail(3);
    const g = share<R>(w.transport('g'), guest(jh.id), null, w.hooks('g'));
    w.connect('g', g);
    await w.settle();
    expect(g.campaign!.work.h.i).toBe(mine);
    expect(g.campaign!.failed.h).toEqual([3]);
  });

  it('two peers failing a ligand make it stuck, a third peer that has not failed it prevents that', async () => {
    const w = world();
    const jh = await host('ligands:2');
    const a = share<R>(w.transport('a'), jh, 2, w.hooks('a')), b = share<R>(w.transport('b'), guest(jh.id), null, w.hooks('b'));
    w.connect('a', a); w.connect('b', b);
    await w.settle();
    a.fail(0); b.fail(0);
    await w.settle();
    expect(a.stuck()).toEqual([0]);
    expect(b.stuck()).toEqual([0]);
    expect(a.campaign!.done.filter((d) => !d).length).toBe(2);
    const c = share<R>(w.transport('c'), guest(jh.id), null, w.hooks('c'));
    w.connect('c', c);
    await w.settle();
    expect(a.stuck()).toEqual([]); // c has not failed it
    w.nodes.delete('c');
    expect(a.stuck()).toEqual([0]);
    a.finish(0, 'a');
    expect(a.stuck()).toEqual([]);
  });

  it('inputs that ready() refuses: the error reaches the caller and the joiner asks the next peer', async () => {
    const w = world();
    const jh = await host('ligands:2');
    const h1 = share<R>(w.transport('h1'), jh, 2, w.hooks('h1')), h2 = share<R>(w.transport('h2'), jh, 2, w.hooks('h2'));
    w.connect('h1', h1); w.connect('h2', h2);
    let bad = true;
    const g = share<R>(w.transport('g'), guest(jh.id), null, { ...w.hooks('g'), ready: (text) => { if (bad) { bad = false; throw new Error('unusable'); } return w.hooks('g').ready(text); } });
    w.connect('g', g);
    await expect(w.settle()).rejects.toThrow('unusable');
    await w.settle();
    expect(g.campaign).not.toBeNull();
    expect(w.loaded.g).toBe('ligands:2');
  });

  it('every peer serving unusable inputs is tried once, then the joiner waits for the timer', async () => {
    const w = world();
    const jh = await host('ligands:2');
    for (const n of ['h1', 'h2', 'h3']) w.connect(n, share<R>(w.transport(n), jh, 2, w.hooks(n)));
    let calls = 0;
    const g = share<R>(w.transport('g'), guest(jh.id), null, { ...w.hooks('g'), ready: () => { calls++; throw new Error('unusable'); } });
    w.connect('g', g);
    for (let k = 0; k < 20; k++) await w.settle().catch(() => {});
    expect(calls).toBe(3);
  });
});
