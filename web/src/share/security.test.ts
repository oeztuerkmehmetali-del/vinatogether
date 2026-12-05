import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLigandPdbqt } from '../prep/pdbqt';
import { decodeState, encodeState, pack, unpack, type RunState } from '../ui/resume';
import type { RunSettings } from '../ui/session';
import { beat, create, finish, receive as campaignReceive } from './campaign';
import { ask, guest, host, MAX_INPUTS_CHARS, receive as joinReceive } from './join';
import { fetchTurn, peerLimiter, perPeer } from './room';
import { createResultVerifier } from './verify';

const fx = (n: string) => readFileSync(new URL(`../prep/__fixtures__/${n}`, import.meta.url), 'utf8');
const ref = JSON.parse(fx('refscore/refscore.json')) as {
  poses: Array<{ name: string; xyz: number[][]; qvina: { affinity: number } }>;
};
const recText = fx('rec.pdbqt');
const ligText = fx('lig.pdbqt');
const parsedLig = parseLigandPdbqt(ligText, 'lig');

describe('security: physical & structural verification of peer results (verify.ts)', () => {
  const box = { center: [10, 10, 25] as [number, number, number], size: [30, 30, 30] as [number, number, number] };
  const recMol = { name: 'rec.pdbqt', format: 'pdbqt', text: recText };
  const ligMol = { name: 'lig.pdbqt', format: 'pdbqt', text: ligText };

  it('accepts genuine qvina poses and rejects fake/inflated affinities on real structures', () => {
    const v = createResultVerifier(recMol, [ligMol], box, 9);
    const p0 = ref.poses[0];
    const coords = Float32Array.from(p0.xyz.flat());
    const honest = {
      engine: 'wasm-mt',
      secs: 2.4,
      lag: 0.1,
      ligand: parsedLig.ligand,
      poses: [{ coords, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    };
    expect(v.verify(0, honest)).toBe(true);

    // Malicious peer fabricates a -25.0 kcal/mol hit without changing coordinates
    const forgedScore = {
      ...honest,
      poses: [{ coords, affinity: -25.0, rmsdLower: 0, rmsdUpper: 0 }],
    };
    expect(v.verify(0, forgedScore)).toBe(false);
  });

  it('rejects covalent bond-collapsing / atom-teleportation attacks', () => {
    const v = createResultVerifier(recMol, [ligMol], box, 9);
    const p0 = ref.poses[0];
    const collapsed = Float32Array.from(p0.xyz.flat());
    // Collapse atom 1 onto bonded atom 0 to stack multiple atoms on one receptor H-bond site
    collapsed[3] = collapsed[0];
    collapsed[4] = collapsed[1];
    collapsed[5] = collapsed[2];
    const payload = {
      engine: 'webgpu',
      secs: 1.1,
      ligand: parsedLig.ligand,
      poses: [{ coords: collapsed, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    };
    expect(v.verify(0, payload)).toBe(false);
  });

  it('rejects out-of-box poses, wrong-ligand substitution, spoofed engine names, and invalid bounds', () => {
    const v = createResultVerifier(recMol, [ligMol], box, 9);
    const p0 = ref.poses[0];
    const coords = Float32Array.from(p0.xyz.flat());
    const base = {
      engine: 'wasm-st',
      secs: 1.0,
      ligand: parsedLig.ligand,
      poses: [{ coords, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    };

    // Out-of-box coordinates (+500 A translation)
    const far = Float32Array.from(coords, (x) => x + 500);
    expect(v.verify(0, { ...base, poses: [{ ...base.poses[0], coords: far, affinity: 0 }] })).toBe(false);

    // Wrong ligand index / atom-type substitution
    expect(v.verify(1, base)).toBe(false);
    const wrongTypes = {
      ...parsedLig.ligand,
      atoms: parsedLig.ligand.atoms.map((a, idx) => (idx === 0 ? { ...a, type: 'O_DA' } : a)),
    };
    expect(v.verify(0, { ...base, ligand: wrongTypes })).toBe(false);

    // Spoofed engine string (e.g. HTML/script injection attempt)
    expect(v.verify(0, { ...base, engine: '<img src=x onerror=alert(1)>' })).toBe(false);

    // Negative / absurd timing or inverted RMSD bounds
    expect(v.verify(0, { ...base, secs: -5 })).toBe(false);
    expect(v.verify(0, { ...base, secs: 999_999 })).toBe(false);
    expect(v.verify(0, { ...base, poses: [{ ...base.poses[0], rmsdLower: 3, rmsdUpper: 1 }] })).toBe(false);
  });

  it('sanitizes control characters and newlines out of canonical ligand names', () => {
    const v = createResultVerifier(null, [{ name: 'evil\nC 0 0 0\r\x00name', format: 'smi', text: 'x' }], box, 9);
    const clean = v.canonicalLigand(0, { name: 'bad\nline2\x07', atoms: [{ x: 0, y: 0, z: 0, charge: 0, ad: 'C', type: 'C_H' }], rotatableBonds: [] });
    expect(clean.name).not.toMatch(/[\r\n\x00-\x1f]/);
  });
});

describe('security: campaign protocol anti-spoofing & prototype-pollution immunity (campaign.ts)', () => {
  it('blocks lexicographic zero-byte peer ID spoofing from hijacking finished ligands', () => {
    const c = create<string>('camp', 2);
    campaignReceive(c, 'peerA123', { t: 'done', id: 'camp', i: 0, peer: 'peerA123', result: 'honest' });
    // Control bytes, spaces, and punctuation are < 'peerA123' in ASCII; all must be rejected
    for (const spoof of ['\x00', '\x01admin', ' a', '!winner', '__proto__', 'constructor', 'a'.repeat(65)]) {
      campaignReceive(c, 'peerB456', { t: 'done', id: 'camp', i: 0, peer: spoof, result: 'poison' });
      campaignReceive(c, spoof, { t: 'done', id: 'camp', i: 0, peer: spoof, result: 'poison' });
    }
    expect(c.done[0]).toEqual({ peer: 'peerA123', result: 'honest' });
  });

  it('prevents prototype pollution and oversized array amplification on work/failed/have/claim', () => {
    const c = create<string>('camp', 3);
    for (const proto of ['__proto__', 'constructor', 'prototype', 'toString']) {
      campaignReceive(c, proto, { t: 'claim', id: 'camp', peer: proto, n: 1, i: 0 });
      campaignReceive(c, proto, { t: 'failed', id: 'camp', peer: proto, list: [0] });
      campaignReceive(c, proto, { t: 'beat', id: 'camp', digest: '0', failed: [0] });
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(c.work)).toEqual([]);
    expect(Object.keys(c.failed)).toEqual([]);

    // Oversized `have.peers` and `claim.also` arrays are dropped
    finish(c, 'peerA', 0, 'ok');
    expect(campaignReceive(c, 'peerB', { t: 'have', id: 'camp', peers: new Array(100).fill(null) }).out).toEqual([]);
    campaignReceive(c, 'peerB', { t: 'claim', id: 'camp', peer: 'peerB', n: 1, i: 0, also: new Array(100).fill(1) });
    expect(c.work.peerB).toBeUndefined();
    expect(campaignReceive(c, 'peerB', beat(c, 'peerB')).out).toEqual([]);
  });
});

describe('security: untrusted inputs, session parameter bombs & unpack hardening (join.ts & resume.ts)', () => {
  it('drops oversized inputs payloads in join.ts before hashing', async () => {
    const g = guest('0'.repeat(64));
    ask(g, ['host1']);
    const big = 'a'.repeat(MAX_INPUTS_CHARS + 10);
    const res = await joinReceive(g, 'host1', { t: 'inputs', id: g.id, text: big }, ['host1']);
    expect(res.ready).toBe(false);
    expect(g.text).toBeNull();
  });

  it('rejects host/session parameter bombs (extreme exhaustiveness, modes, box size, bad formats) and strips __proto__', () => {
    const box = { center: [0, 0, 0] as [number, number, number], size: [25, 25, 25] as [number, number, number] };
    const run: RunSettings = {
      engine: 'wasm-st', version: 'quick', quickShare: 0.2, exhaustiveness: 8, seed: 42, numModes: 9,
      box, prepared: true, environment: '', startedAt: '2026-01-01T00:00:00Z',
    };
    const mol = { name: 'a', format: 'sdf', text: 'x', smiles: '' };
    const valid = (): RunState => ({
      v: 1, saved: '', raw: mol, receptor: mol, smilesText: '', prepared: true,
      preset: 'quick', exhaustiveness: 8, seed: 42, numModes: 9, box, rows: [], lastRun: run,
    });

    expect(() => decodeState({ resume: encodeState(valid()) })).not.toThrow();
    expect(() => decodeState({ resume: encodeState({ ...valid(), exhaustiveness: 1_000_000 }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), exhaustiveness: 0 }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), numModes: 5000 }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), seed: -1 }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), preset: 'evil' }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), box: { center: [0, 0, 0], size: [5000, 20, 20] } }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), box: { center: [0, 0, 0], size: [-5, 20, 20] } }) })).toThrow(/damaged/);
    expect(() => decodeState({ resume: encodeState({ ...valid(), raw: { ...mol, format: 'exe' } }) })).toThrow(/damaged/);

    // Prototype pollution check on unpack()
    const polluted = unpack(JSON.parse('{"a":1,"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}')) as Record<string, unknown>;
    expect(polluted.a).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(() => unpack(pack({ arr: new Float32Array(2_000_005) }))).toThrow(/oversized/);
  });

  it('enforces HTTPS on TURN endpoints, sanitizes ICE URLs, rate-limits floods, and recovers from send rejections', async () => {
    const okFetch = (async () => ({ ok: true, json: async () => [{ urls: 'turns:turn.example:443', username: 'u', credential: 'p' }] })) as unknown as typeof fetch;
    // Plaintext remote HTTP TURN credential endpoint must be refused
    expect(await fetchTurn('http://insecure.example/turn', okFetch)).toBeUndefined();
    expect(await fetchTurn('javascript:alert(1)', okFetch)).toBeUndefined();
    expect(await fetchTurn('https://secure.example/turn', okFetch)).toHaveLength(1);
    expect(await fetchTurn('http://localhost:8787/turn', okFetch)).toHaveLength(1);

    // Malicious ICE schemes inside JSON response must be filtered out
    const badIce = (async () => ({ ok: true, json: async () => [{ urls: 'https://evil.example' }, { urls: 'stun:stun.example:3478' }] })) as unknown as typeof fetch;
    expect(await fetchTurn('https://secure.example/turn', badIce)).toEqual([{ urls: 'stun:stun.example:3478' }]);

    // Sliding-window rate limiter drops message floods
    let clock = 1000;
    const lim = peerLimiter(3, 5000, () => clock);
    expect([lim.allow('p1'), lim.allow('p1'), lim.allow('p1'), lim.allow('p1')]).toEqual([true, true, true, false]);
    expect(lim.allow('p2')).toBe(true); // independent bucket per peer
    clock += 5001;
    expect(lim.allow('p1')).toBe(true);

    // perPeer recovers cleanly when send rejects and enforces maxQueue
    const delivered: number[] = [];
    let failFirst = true;
    const q = perPeer<number>(async (_to, m) => {
      if (failFirst) { failFirst = false; throw new Error('boom'); }
      delivered.push(m);
    }, 1, undefined, 2);
    q.send('p1', 1);
    q.send('p1', 2);
    q.send('p1', 3);
    q.send('p1', 4); // maxQueue=2 drops 2, keeps [3, 4] while 1 is in flight
    await new Promise((r) => setTimeout(r, 10));
    expect(delivered).toEqual([3, 4]);
    expect(await host('ok')).toBeDefined();
  });
});
