import { describe, expect, it, vi } from 'vitest';
import { createInboundGate, fetchTurn, MAX_RESULT_WIRE_BYTES, perPeer, turnFromEnv } from './room';

const reply = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
const s = { urls: 'turn:t.example:3478', username: 'u', credential: 'p' };

describe('fetchTurn', () => {
  it('accepts a bare list (Metered) and an iceServers object (Cloudflare)', async () => {
    expect(await fetchTurn('https://e', reply([s]))).toEqual([s]);
    expect(await fetchTurn('https://e', reply({ iceServers: s }))).toEqual([s]);
  });
  it('falls back (undefined) on no url, HTTP error, network error or empty answer', async () => {
    expect(await fetchTurn(undefined, reply([s]))).toBeUndefined();
    expect(await fetchTurn('https://e', reply([s], false))).toBeUndefined();
    expect(await fetchTurn('https://e', (async () => { throw new Error('offline'); }) as typeof fetch)).toBeUndefined();
    expect(await fetchTurn('https://e', reply({}))).toBeUndefined();
    expect(await fetchTurn('https://e', reply([{ urls: 'turn:t.example:3478' }]))).toBeUndefined();
    expect(await fetchTurn('https://e', reply([{ urls: 'stun:s.example' }, { urls: 'turns:t.example', username: 'u' }, s])))
      .toEqual([{ urls: 'stun:s.example' }, s]);
  });
});

describe('fetchTurn timeout', () => {
  it('aborts a request that hangs for 5 s, and leaves no timer after a fast reply', async () => {
    vi.useFakeTimers();
    try {
      const hang = ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
      const slow = fetchTurn('https://e', hang);
      await vi.advanceTimersByTimeAsync(4999);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(2);
      expect(await slow).toBeUndefined();
      expect(await fetchTurn('https://e', reply([s]))).toEqual([s]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

describe('turnFromEnv', () => {
  it('is off when no TURN url is baked in', () => {
    expect(turnFromEnv({})).toBeUndefined();
    expect(turnFromEnv({ VITE_TURN_URLS: ' , ' })).toBeUndefined();
    expect(turnFromEnv({ VITE_TURN_URLS: 'turn:a.example:3478', VITE_TURN_USERNAME: 'u' })).toBeUndefined();
  });
  it('splits a comma list and carries the credentials', () => {
    expect(turnFromEnv({ VITE_TURN_URLS: 'turn:a.example:3478, turns:a.example:443', VITE_TURN_USERNAME: 'u', VITE_TURN_CREDENTIAL: 'p' }))
      .toEqual([{ urls: ['turn:a.example:3478', 'turns:a.example:443'], username: 'u', credential: 'p' }]);
  });
});

describe('perPeer', () => {
  it('keeps at most `limit` sends on the way per peer, sends the rest in order, and drops what waits for a peer that left', async () => {
    const sent: string[] = [], open: (() => void)[] = [];
    const out = perPeer<number>((to, m) => new Promise<void>((r) => { sent.push(`${to}${m}`); open.push(r); }), 2);
    for (const m of [1, 2, 3, 4]) out.send('a', m);
    out.send('b', 1);
    expect(sent).toEqual(['a1', 'a2', 'b1']); // a is full, b has its own line
    open[0]();
    await Promise.resolve();
    expect(sent).toEqual(['a1', 'a2', 'b1', 'a3']);
    out.drop('a');
    open[1]();
    await Promise.resolve();
    expect(sent).toHaveLength(4); // a4 was waiting when a left
  });
});

describe('createInboundGate', () => {
  it('throttles want/have amplification floods per peer and bounds >2 MB input frames while joining', () => {
    let t = 1000;
    let awaitingInputs = true;
    const gate = createInboundGate(() => awaitingInputs, () => t);

    // Per-peer `want`: 1 per 10 s; per-peer `have`: 4 per 10 s (covers hello + two 5 s heartbeats + rejoin burst without starving catch-up)
    expect(gate.allowCtrl('evil', { t: 'want', id: 'x' })).toBe(true);
    expect(gate.allowCtrl('evil', { t: 'want', id: 'x' })).toBe(false);
    expect(gate.allowCtrl('other', { t: 'want', id: 'x' })).toBe(true);
    for (let k = 0; k < 4; k++) expect(gate.allowCtrl('evil', { t: 'have', id: 'x', peers: [] })).toBe(true);
    expect(gate.allowCtrl('evil', { t: 'have', id: 'x', peers: [] })).toBe(false);
    // Dropping a disconnected peer resets its bucket cleanly so rejoin never starves
    gate.drop('evil');
    expect(gate.allowCtrl('evil', { t: 'have', id: 'x', peers: [] })).toBe(true);

    // Large >2 MB frames allowed at most 4 times per 15 s per peer while awaiting inputs, so one peer cannot block the host
    const big = MAX_RESULT_WIRE_BYTES + 1024;
    for (let k = 0; k < 4; k++) expect(gate.allowBytes('bulk', big, 'evil')).toBe(true);
    expect(gate.allowBytes('bulk', big, 'evil')).toBe(false);
    expect(gate.allowBytes('bulk', big, 'host')).toBe(true);
    gate.drop('evil');
    expect(gate.allowBytes('bulk', big, 'evil')).toBe(true);
    t += 16_000;
    expect(gate.allowCtrl('evil', { t: 'want', id: 'x' })).toBe(true);
    awaitingInputs = false;
    expect(gate.allowBytes('bulk', big, 'host')).toBe(false);
    expect(gate.allowBytes('bulk', MAX_RESULT_WIRE_BYTES, 'host')).toBe(true);
  });
});
