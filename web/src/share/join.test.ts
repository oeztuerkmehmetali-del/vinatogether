import { describe, expect, it } from 'vitest';
import { ask, guest, host, receive, sha256, type Join, type JoinOut } from './join';

/** Delivers messages between simulated browsers until none are left; `lie` replaces what a peer sends as inputs. */
async function run(peers: Record<string, Join>, first: { from: string; out: JoinOut[] }, lie: Record<string, string> = {}) {
  const mail = first.out.map((o) => ({ from: first.from, ...o }));
  const ready: string[] = [];
  const asked: string[] = [];
  while (mail.length) {
    const m = mail.shift()!;
    if (m.msg.t === 'want') asked.push(m.to);
    const msg = m.msg.t === 'inputs' && m.from in lie ? { ...m.msg, text: lie[m.from] } : m.msg;
    const r = await receive(peers[m.to], m.from, msg, Object.keys(peers).filter((p) => p !== m.to));
    if (r.ready) ready.push(m.to);
    mail.push(...r.out.map((o) => ({ from: m.to, ...o })));
  }
  return { ready, asked };
}

describe('joining a shared campaign', () => {
  it('a late joiner gets the inputs from a peer and they match the id in the link', async () => {
    const h = await host('receptor+ligands+settings');
    expect(h.id).toBe(await sha256('receptor+ligands+settings'));
    const g = guest(h.id);
    const { ready } = await run({ h, g }, { from: 'g', out: ask(g, ['h']) });
    expect(ready).toEqual(['g']);
    expect(g.text).toBe('receptor+ligands+settings');
    expect(ask(g, ['h'])).toEqual([]); // nothing more to ask once the inputs are in
  });

  it('refuses a copy that does not match the link and asks the next peer', async () => {
    const h = await host('real inputs');
    const liar = await host('real inputs');
    const g = guest(h.id);
    const { ready, asked } = await run({ liar, h, g }, { from: 'g', out: ask(g, ['liar', 'h']) }, { liar: 'other receptor' });
    expect(asked).toEqual(['liar', 'h']);
    expect(ready).toEqual(['g']);
    expect(g.text).toBe('real inputs');
  });

  it('moves on when the peer asked has no inputs yet, leaves, or does not answer; one request at a time', async () => {
    const h = await host('x');
    const g = guest(h.id), other = guest(h.id);
    expect(ask(g, [])).toEqual([]); // alone: nobody to ask
    expect(ask(g, ['other', 'h']).map((o) => o.to)).toEqual(['other']);
    expect(ask(g, ['other', 'h'])).toEqual([]); // a request is open: no second one
    // the peer asked is itself still joining: it says so and the next peer is asked
    const [reply] = (await receive(other, 'g', { t: 'want', id: h.id }, ['g', 'h'])).out;
    expect(reply.msg).toEqual({ t: 'inputs', id: h.id, text: null });
    expect((await receive(g, 'other', reply.msg, ['other', 'h'])).out.map((o) => o.to)).toEqual(['h']);
    // the peer asked leaves: the remaining peer is asked again (everyone tried, so the round restarts)
    expect(ask(g, ['other']).map((o) => o.to)).toEqual(['other']);
    // no answer in time: next peer
    expect(ask(g, ['other', 'h'], true).map((o) => o.to)).toEqual(['h']);
  });

  it('two browsers that are both still joining do not ask each other without pause', async () => {
    const a = guest('00'), b = guest('00');
    const { asked } = await run({ a, b }, { from: 'a', out: ask(a, ['b']) });
    expect(asked).toEqual(['b']); // b has nothing: a waits for the timer instead of asking again at once
    expect(ask(a, ['b']).map((o) => o.to)).toEqual(['b']); // the timer's next call asks again
  });

  it('ignores inputs nobody asked for and messages of another campaign', async () => {
    const h = await host('x');
    const g = guest(h.id);
    ask(g, ['h', 'stranger']);
    expect((await receive(g, 'stranger', { t: 'inputs', id: h.id, text: 'x' }, ['h', 'stranger'])).ready).toBe(false);
    expect(g.text).toBeNull();
    expect((await receive(h, 'g', { t: 'want', id: 'other-campaign' }, ['g'])).out).toEqual([]);
  });

  it('accepts a verified late reply from a previously asked peer after timeout moved on', async () => {
    const h = await host('large-library-inputs');
    const g = guest(h.id);
    expect(ask(g, ['h', 'other']).map((o) => o.to)).toEqual(['h']);
    expect(ask(g, ['h', 'other'], true).map((o) => o.to)).toEqual(['other']);
    const r = await receive(g, 'h', { t: 'inputs', id: h.id, text: 'large-library-inputs' }, ['h', 'other']);
    expect(r.ready).toBe(true);
    expect(g.text).toBe('large-library-inputs');
  });
});
