import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildLigandTables } from '../engines/webgpu/ligandModel';
import { adInfo } from '../prep/atomTypes';
import { gridGeometry } from '../prep/grid';
import { prepareMolecule } from '../prep/molecule';
import { parseLigandPdbqt } from '../prep/pdbqt';
import { pdbElement } from '../prep/protonate';
import { prepareAll, setWorkerFactory, setWorkerTimeout } from '../tools/api';
import { checkValence } from '../tools/run';
import { buildPosesPdbqt, buildPosesSdf, buildResultsCsv } from '../ui/export';
import { decodeState, encodeState, pack, unpack, type RunState } from '../ui/resume';
import type { RunSettings } from '../ui/session';
import { sanitizeMolText } from '../ui/molSanitize';
import { beat, create, finish, receive as campaignReceive } from './campaign';
import { ask, guest, host, MAX_INPUTS_CHARS, receive as joinReceive } from './join';
import { allowWireBytes, fetchTurn, MAX_CTRL_WIRE_BYTES, MAX_INPUTS_WIRE_BYTES, MAX_RESULT_WIRE_BYTES, peerLimiter, perPeer, relaysFromEnv, stunFromEnv } from './room';
import { share, type Transport } from './share';
import { createRoomSigner } from './sign';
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
    const rec = { name: 'rec', format: 'pdb', text: 'x', smiles: '' };
    const mol = { name: 'a', format: 'sdf', text: 'x', smiles: '' };
    const valid = (): RunState => ({
      v: 1, saved: '', raw: rec, receptor: rec, smilesText: '', prepared: true,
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

describe('security: cryptographic ECDSA P-256 author signatures, wire caps & institutional relay defaults', () => {
  it('verifies ECDSA P-256 signed done results across mesh peers and rejects unsigned, forged, or Sybil key-grinding attacks', async () => {
    const jh = await host('ligands:4');
    const signerA = await createRoomSigner();
    const signerB = await createRoomSigner();
    const mail: Array<{ from: string; to: string; msg: unknown }> = [];
    const nodes = new Map<string, ReturnType<typeof share<string>>>();
    const mkTransport = (me: string): Transport => ({
      me,
      peers: () => [...nodes.keys()].filter((p) => p !== me),
      send: (to, msg) => {
        for (const p of to ? [to] : [...nodes.keys()].filter((q) => q !== me)) {
          mail.push({ from: me, to: p, msg: JSON.parse(JSON.stringify(msg)) });
        }
      },
    });
    const flush = async () => {
      while (mail.length) {
        const m = mail.shift()!;
        await nodes.get(m.to)?.message(m.from, m.msg);
      }
    };

    const nodeA = share<string>(mkTransport('peerA'), jh, 4, { ready: () => 4, ok: () => true, result: () => {} }, signerA);
    const nodeB = share<string>(mkTransport('peerB'), guest(jh.id), null, { ready: () => 4, ok: () => true, result: () => {} }, signerB);
    nodes.set('peerA', nodeA);
    nodes.set('peerB', nodeB);
    nodeA.peerJoined('peerB');
    nodeB.peerJoined('peerA');
    await flush();

    // Legitimate signed result from peerA is accepted by peerB
    await nodeA.finish(0, 'pose-from-A');
    await flush();
    expect(nodeB.campaign?.done[0]?.result).toBe('pose-from-A');
    expect(nodeB.campaign?.done[0]?.author).toBe(signerA.author);

    // 1. Unsigned done message is rejected
    await nodeB.message('peerA', { t: 'done', id: jh.id, i: 1, peer: 'peerA', result: 'unsigned-spoof' });
    expect(nodeB.campaign?.done[1]).toBeNull();

    // 2. Tampered result payload with valid pub/author/sig is rejected
    const validAuth = await signerA.signDone(jh.id, 1, 'peerA', 'honest-pose');
    await nodeB.message('peerA', { t: 'done', id: jh.id, i: 1, peer: 'peerA', ...validAuth, result: 'tampered-pose' });
    expect(nodeB.campaign?.done[1]).toBeNull();

    // 3. Forged author string (trying to grind tie-break hash without matching SHA-256(pub)) is rejected
    await nodeB.message('peerA', { t: 'done', id: jh.id, i: 1, peer: 'peerA', ...validAuth, author: '0'.repeat(24), result: 'honest-pose' });
    expect(nodeB.campaign?.done[1]).toBeNull();

    // 4. Direct sender key-rotation / tie-break grinding (peerA trying to use a 2nd keypair) is rejected
    const groundSigner = await createRoomSigner();
    const groundAuth = await groundSigner.signDone(jh.id, 1, 'peerA', 'ground-pose');
    await nodeB.message('peerA', { t: 'done', id: jh.id, i: 1, peer: 'peerA', ...groundAuth, result: 'ground-pose' });
    expect(nodeB.campaign?.done[1]).toBeNull();
  });

  it('enforces pre-allocation wire caps and defaults exclusively to institutional relay + non-Google STUN', () => {
    expect(allowWireBytes('ctrl', MAX_CTRL_WIRE_BYTES)).toBe(true);
    expect(allowWireBytes('ctrl', MAX_CTRL_WIRE_BYTES + 1)).toBe(false);
    expect(allowWireBytes('bulk', MAX_RESULT_WIRE_BYTES, false)).toBe(true);
    expect(allowWireBytes('bulk', MAX_RESULT_WIRE_BYTES + 1, false)).toBe(false);
    expect(allowWireBytes('bulk', MAX_INPUTS_WIRE_BYTES, true)).toBe(true);
    expect(allowWireBytes('bulk', MAX_INPUTS_WIRE_BYTES + 1, true)).toBe(false);

    const relays = relaysFromEnv({}, { protocol: 'https:', host: 'tools.fr-03760a70.vm.2.fr.bwcloud-os-instance.de', pathname: '/vinatogether/' });
    expect(relays).toEqual(['wss://tools.fr-03760a70.vm.2.fr.bwcloud-os-instance.de/vinatogether/relay']);
    expect(relays.some((r) => /\.lol|\.mom|snort|primal/.test(r))).toBe(false);

    const stun = stunFromEnv({});
    expect(JSON.stringify(stun)).not.toContain('google');
    expect(JSON.stringify(stun)).toContain('stun.cloudflare.com:3478');
  });
});

describe('security: 3Dmol SDF sanitizer, parser bounds, CSV formula injection & worker watchdog', () => {
  it('strips > <3DMOL_STYLE> prototype-pollution SDF properties while preserving V2000 structure records', () => {
    const maliciousSdf = [
      'evil_lig',
      '  VinaTogether',
      '',
      '  1  0  0  0  0  0  0  0  0  0999 V2000',
      '    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0',
      'M  END',
      '> <3DMOL_STYLE>',
      '{"__proto__":{"polluted":1,"colorfunc":"alert(1)"}}',
      '',
      '$$$$',
    ].join('\n');
    const clean = sanitizeMolText(maliciousSdf, 'sdf');
    expect(clean).not.toContain('3DMOL_STYLE');
    expect(clean).not.toContain('__proto__');
    expect(clean).toContain('M  END\n$$$$');
  });

  it('rejects duplicate-mode stuffing (<0.5 A RMSD) and recomputes canonical RMSD bounds locally', () => {
    const box = { center: [10, 10, 25] as [number, number, number], size: [30, 30, 30] as [number, number, number] };
    const v = createResultVerifier({ name: 'rec.pdbqt', format: 'pdbqt', text: recText }, [{ name: 'lig.pdbqt', format: 'pdbqt', text: ligText }], box, 9);
    const p0 = ref.poses[0];
    const coords = Float32Array.from(p0.xyz.flat());
    const dupPayload = {
      engine: 'wasm-mt',
      secs: 1.0,
      ligand: parsedLig.ligand,
      poses: [
        { coords, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 },
        { coords: Float32Array.from(coords), affinity: p0.qvina.affinity, rmsdLower: 2.0, rmsdUpper: 2.5 },
      ],
    };
    expect(v.verify(0, dupPayload)).toBe(false);
  });

  it('blocks prototype lookups and malformed structures in atomTypes, molecule, grid, valence, and WebGPU tables', () => {
    expect(() => adInfo('constructor')).toThrow(/not a valid AutoDock atom type/);
    expect(() => adInfo('__proto__')).toThrow(/not a valid AutoDock atom type/);
    expect(() => gridGeometry({ center: [0, 0, 0], size: [20, 20, 20] }, 0)).toThrow(/spacing/);
    expect(() => gridGeometry({ center: [0, 0, 0], size: [5000, 20, 20] }, 0.375)).toThrow(/box/);
    expect(() => checkValence('bad\n\n\n  0  0  0  0  0  0            999 V3000\nM  END')).toThrow(/V2000/);
    // Bare CONECT line + hydrogen-only PDB must fail cleanly without null dereference
    expect(() => prepareMolecule('HETATM    1  H   LIG A   1       0.000   0.000   0.000  1.00  0.00           H\nCONECT\n', 'pdb')).toThrow(/no heavy atoms/);
    // Zero-length rotatable bond axis in WebGPU buildLigandTables must fail cleanly instead of producing 0/0 = NaN
    expect(() => buildLigandTables({
      name: 'deg',
      atoms: [
        { x: 0, y: 0, z: 0, ad: 'C', type: 'C', charge: 0 },
        { x: 0, y: 0, z: 0, ad: 'C', type: 'C', charge: 0 },
      ],
      rotatableBonds: [{ a: 0, b: 1, moves: Uint32Array.of(1) }],
    }, { origin: [0, 0, 0], spacing: 0.375, dims: [4, 4, 4], types: ['C_H'], maps: [new Float32Array(64)] })).toThrow(/zero-length/);
  });

  it('neutralizes spreadsheet formula payloads in CSV exports while keeping signed numeric kcal/mol scores intact', () => {
    const csv = buildResultsCsv([
      {
        name: '=cmd|\' /C calc\'!A0',
        smiles: '@SUM(1+1)',
        ligand: parsedLig.ligand,
        poses: [{ coords: new Float32Array(3 * parsedLig.ligand.atoms.length), affinity: -8.45, rmsdLower: 0, rmsdUpper: 0 }],
        secs: 1.2,
        device: 'this computer',
        source: 'CPU',
        status: '-1+1',
      },
    ], {
      engine: 'wasm-mt',
      version: 'optimized\n2,injected,row',
      quickShare: 0,
      exhaustiveness: 8,
      seed: 42,
      numModes: 9,
      box: { center: [0, 0, 0], size: [20, 20, 20] },
      prepared: true,
      environment: '',
      startedAt: '2026-01-01T00:00:00Z',
    });
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('optimized 2,injected,row'); // newline stripped from version comment
    const dataLine = lines[lines.length - 1];
    expect(dataLine).toContain("'=cmd|");
    expect(dataLine).toContain("'@SUM(1+1)");
    expect(dataLine).toContain("'-1+1");
    expect(dataLine).toContain(',-8.45,'); // real negative affinity is untouched
  });

  it('terminates hung preparation workers via watchdog timeout and isolates healthy ligands in a batch', async () => {
    let terminated = 0;
    setWorkerTimeout(40);
    setWorkerFactory(() => {
      const listeners = new Map<string, Set<(ev: unknown) => void>>();
      const w = {
        addEventListener(type: string, fn: (ev: unknown) => void) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          listeners.get(type)?.delete(fn);
        },
        postMessage(msg: { id: number; kind: string; payload: { ligands?: Array<{ name: string }> } }) {
          const ligs = msg.payload.ligands ?? [];
          if (ligs.some((l) => l.name === 'hang')) return; // simulate infinite loop inside Wasm worker
          setTimeout(() => {
            const payload = {
              receptor: { text: 'ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00  0.00           C\n', format: 'pdbqt', hydrogens: 0, added: 0 },
              ligands: ligs.map((l) => ({ name: l.name, smiles: 'C', atoms: 5, hydrogens: 4, charge: 0, gen3d: true, ok: true, mol: 'ok' })),
            };
            listeners.get('message')?.forEach((fn) => fn({ data: { id: msg.id, ok: true, payload } }));
          }, 5);
        },
        terminate() { terminated++; },
      } as unknown as Worker;
      return w;
    });
    try {
      const res = await prepareAll({
        receptor: { text: '', format: 'pdbqt' },
        ligands: [
          { name: 'good1', smiles: 'C', text: 'C', format: 'smi' },
          { name: 'hang', smiles: 'C111', text: 'C111', format: 'smi' },
          { name: 'good2', smiles: 'CC', text: 'CC', format: 'smi' },
        ],
      });
      expect(terminated).toBeGreaterThanOrEqual(2); // batch hang + isolated hang both terminated
      expect(res.ligands.map((l) => [l.name, l.ok])).toEqual([
        ['good1', true],
        ['hang', false],
        ['good2', true],
      ]);
      expect(res.ligands[1].ok === false && res.ligands[1].error).toMatch(/timed out/);
    } finally {
      setWorkerTimeout(0);
      setWorkerFactory(null);
    }
  });

  it('closes all 3Dmol SDF parser-differential bypasses (M  END trailing chars, bare CR, leading-space $$$$, and M  END-less > tags)', () => {
    const base = [
      'evil',
      '  VT',
      '',
      '  1  0  0  0  0  0  0  0  0  0999 V2000',
      '    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0',
    ];
    // 1. Trailing characters after M  END ("M  END 1")
    const v1 = sanitizeMolText([...base, 'M  END 1', '> <3DMOL_STYLE>', '{"__proto__":{"x":1}}', '$$$$'].join('\n'), 'sdf');
    expect(v1).not.toContain('__proto__');
    // 2. Bare \r (CR) line delimiters
    const v2 = sanitizeMolText([...base, 'M  END', '> <3DMOL_STYLE>', '{"__proto__":{"x":1}}', '$$$$'].join('\r'), 'sdf');
    expect(v2).not.toContain('__proto__');
    // 3. Leading spaces before $$$$ across multi-record SDF
    const v3 = sanitizeMolText([
      ...base, 'M  END', '> <3DMOL_STYLE>', '{"__proto__":{"x":1}}', '  $$$$  ',
      ...base, 'M  END 99', '> <3DMOL_STYLE>', '{"__proto__":{"y":2}}', ' $$$$',
    ].join('\n'), 'sdf');
    expect(v3).not.toContain('__proto__');
    expect(v3.match(/\$\$\$\$/g)).toHaveLength(2);
    // 4. Truncated / malformed record without M  END
    const v4 = sanitizeMolText([...base, '> <3DMOL_STYLE>', '{"__proto__":{"z":3}}', '$$$$'].join('\n'), 'sdf');
    expect(v4).not.toContain('__proto__');
  });

  it('verifies all 5 compiled Wasm JS wrappers embed stack-cookie overflow guards and 1 GB prep heap caps', () => {
    for (const rel of ['../../tools/build/fpocket.js', '../../tools/build/reduce.js', '../../tools/build/obabel.js']) {
      const js = readFileSync(new URL(rel, import.meta.url), 'utf8');
      expect(js).toContain('checkStackCookie');
      expect(js).toContain('1073741824'); // -sMAXIMUM_MEMORY=1GB
    }
    for (const rel of ['../../wasm/dist/wd-st.js', '../../wasm/dist/wd-mt.js']) {
      const js = readFileSync(new URL(rel, import.meta.url), 'utf8');
      expect(js).toContain('checkStackCookie');
    }
  });

  it('enforces rigid torsion-segment distance invariance, 1-to-1 peer/author bijection, self-impersonation blocks, uppercase cofactor elements, and extended CSV/SDF escaping', async () => {
    // 1. Uppercase 2-letter elements in PDB cols 77-78 (e.g. heme FE, ZN, CL, BR)
    expect(pdbElement('HETATM 1001 FE   HEM A 200       1.000   2.000   3.000  1.00 10.00          FE')).toBe('Fe');
    expect(pdbElement('HETATM 1002 ZN   ZN  A 201       1.000   2.000   3.000  1.00 10.00          ZN')).toBe('Zn');
    expect(pdbElement('HETATM 1003 CL1  LIG A 202       1.000   2.000   3.000  1.00 10.00          CL')).toBe('Cl');

    // 2. Duplicate PDBQT serial & mismatched ENDBRANCH rejected
    const dupSerial = [
      'ROOT',
      'ATOM      1  C1  LIG A   1       0.000   0.000   0.000  1.00  0.00     0.000 C ',
      'ATOM      1  C2  LIG A   1       1.500   0.000   0.000  1.00  0.00     0.000 C ',
      'ENDROOT',
      'TORSDOF 0',
    ].join('\n');
    expect(() => parseLigandPdbqt(dupSerial, 'dup')).toThrow(/duplicate atom serial/);

    // 3. Rigid-segment non-bonded distortion rejected by ResultVerifier
    const box = { center: [10, 10, 25] as [number, number, number], size: [30, 30, 30] as [number, number, number] };
    const v = createResultVerifier({ name: 'rec.pdbqt', format: 'pdbqt', text: recText }, [{ name: 'lig.pdbqt', format: 'pdbqt', text: ligText }], box, 9);
    const p0 = ref.poses[0];
    const bent = Float32Array.from(p0.xyz.flat());
    // Displace atom 0 by 0.22 A (within 0.25 A 1-2 bond tolerance for some neighbors, but >0.15 A rigid-segment invariance)
    bent[0] += 0.22;
    expect(v.verify(0, {
      engine: 'wasm-mt',
      secs: 1.0,
      ligand: parsedLig.ligand,
      poses: [{ coords: bent, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    })).toBe(false);

    // 4. Bijective peer <-> author pinning and self-impersonation rejection in RoomSigner
    const selfSigner = await createRoomSigner('mePeer1');
    const otherSigner = await createRoomSigner('peerTwo');
    // Remote peer signing a message claiming m.peer === 'mePeer1' (self-impersonation) must be rejected!
    const spoofSelf = await otherSigner.signDone('camp1', 0, 'mePeer1', 'res');
    expect(await selfSigner.verifyDone('peerTwo', 'camp1', { id: 'camp1', i: 0, peer: 'mePeer1', ...spoofSelf, result: 'res' })).toBe(false);
    // Valid message for 'peerTwo' succeeds and pins otherSigner.author <-> 'peerTwo'
    const okTwo = await otherSigner.signDone('camp1', 0, 'peerTwo', 'res');
    expect(await selfSigner.verifyDone('peerTwo', 'camp1', { id: 'camp1', i: 0, peer: 'peerTwo', ...okTwo, result: 'res' })).toBe(true);
    // Same author trying to claim a second transport peer ID 'peerThree' must be rejected!
    const secondAlias = await otherSigner.signDone('camp1', 1, 'peerThree', 'res');
    expect(await selfSigner.verifyDone('peerTwo', 'camp1', { id: 'camp1', i: 1, peer: 'peerThree', ...secondAlias, result: 'res' })).toBe(false);

    // 5. Leading-whitespace / pipe CSV formula injection & SDF delimiter injection
    const csv = buildResultsCsv([{
      name: '  =HYPERLINK("http://evil")',
      smiles: '|cmd',
      ligand: parsedLig.ligand,
      poses: [{ coords: Float32Array.from(p0.xyz.flat()), affinity: -7.1, rmsdLower: 0, rmsdUpper: 0 }],
      secs: 1,
      device: 'this computer',
      source: 'CPU',
      status: '1 modes',
    }], null);
    expect(csv).toContain("'  =HYPERLINK");
    expect(csv).toContain("'|cmd");
    const sdf = buildPosesSdf([{
      name: '$$$$_evil',
      smiles: '> <3DMOL_STYLE>',
      ligand: parsedLig.ligand,
      poses: [{ coords: Float32Array.from(p0.xyz.flat()), affinity: -7.1, rmsdLower: 0, rmsdUpper: 0 }],
      secs: 1,
      device: 'this computer',
      source: 'CPU',
      status: '1 modes',
    }]);
    expect(sdf.split('\n')[0]).toBe('__evil');
    expect(sdf).not.toContain('\n> <3DMOL_STYLE>');

    // 6. Round-3: forwarded peerId squatting blocked on live connected peers & evicted by authoritative direct transport
    const livePeers = new Set(['peerHonestH', 'peerAttackerM']);
    const victimSigner = await createRoomSigner();
    victimSigner.bindSelf('peerVictimV', (pid) => livePeers.has(pid));
    const squatterKey = await createRoomSigner('peerSquatKey');
    const honestSigner = await createRoomSigner('peerHonestH');
    // Attacker tries to squat connected peer 'peerHonestH' via forwarded gossip before H speaks -> blocked immediately!
    const squatLive = await squatterKey.signDone('camp1', 0, 'peerHonestH', 'res');
    expect(await victimSigner.verifyDone('peerAttackerM', 'camp1', { id: 'camp1', i: 0, peer: 'peerHonestH', ...squatLive, result: 'res' })).toBe(false);
    // Even if 'peerLateL' was not yet connected when attacker squatted 'peerLateL', when 'peerLateL' connects and speaks directly (m.peer === from), its authoritative key evicts the squat!
    const squatLate = await squatterKey.signDone('camp1', 0, 'peerLateL', 'res');
    expect(await victimSigner.verifyDone('peerAttackerM', 'camp1', { id: 'camp1', i: 0, peer: 'peerLateL', ...squatLate, result: 'res' })).toBe(true);
    livePeers.add('peerLateL');
    const lateHonest = await honestSigner.signDone('camp1', 1, 'peerLateL', 'res');
    expect(await victimSigner.verifyDone('peerLateL', 'camp1', { id: 'camp1', i: 1, peer: 'peerLateL', ...lateHonest, result: 'res' })).toBe(true);
    // Once confirmed directly, attacker's squatterKey is permanently evicted for 'peerLateL'
    const squatRetry = await squatterKey.signDone('camp1', 2, 'peerLateL', 'res');
    expect(await victimSigner.verifyDone('peerAttackerM', 'camp1', { id: 'camp1', i: 2, peer: 'peerLateL', ...squatRetry, result: 'res' })).toBe(false);

    // 7. Round-3: PDBQT fixed-column charge width (cols 71-76) & out-of-range pose skip
    const extremeLig = structuredClone(parsedLig.ligand);
    extremeLig.atoms[0].charge = -99.999;
    extremeLig.atoms[0].ad = 'OA';
    const pdbqt = buildPosesPdbqt([{
      name: 'lig1',
      smiles: 'CO',
      ligand: extremeLig,
      poses: [
        { coords: Float32Array.from(p0.xyz.flat()), affinity: -7.1, rmsdLower: 0, rmsdUpper: 0 },
        { coords: Float32Array.from(p0.xyz.flat().map((c) => c - 5000)), affinity: -6.5, rmsdLower: 1, rmsdUpper: 2 },
      ],
      secs: 1,
      device: 'this computer',
      source: 'CPU',
      status: '2 modes',
    }], true);
    expect((pdbqt.match(/^MODEL /gm) ?? []).length).toBe(1); // out-of-range -5000 A pose skipped rather than flattened
    const firstHet = pdbqt.split('\n').find((l) => l.startsWith('HETATM'))!;
    expect(firstHet.slice(77, 79)).toBe('OA');

    // 8. Round-4: concurrent verifyDone serialization (no TOCTOU split-brain), forwarded-Sybil cap, XS-only export fallback, and per-atom box bound
    const raceVictim = await createRoomSigner('victimRace');
    const raceA = await createRoomSigner('peerRaceX');
    const raceB = await createRoomSigner('peerRaceX');
    const [mRaceA, mRaceB] = await Promise.all([
      raceA.signDone('campR', 0, 'peerRaceX', 'r0'),
      raceB.signDone('campR', 1, 'peerRaceX', 'r1'),
    ]);
    const [okRaceA, okRaceB] = await Promise.all([
      raceVictim.verifyDone('peerRaceX', 'campR', { id: 'campR', i: 0, peer: 'peerRaceX', ...mRaceA, result: 'r0' }),
      raceVictim.verifyDone('peerRaceX', 'campR', { id: 'campR', i: 1, peer: 'peerRaceX', ...mRaceB, result: 'r1' }),
    ]);
    expect([okRaceA, okRaceB].filter(Boolean)).toHaveLength(1); // serialized: second distinct key from same peer rejected!

    // Forwarded-Sybil cap (<= 192 out of 256 room slots, reserving >= 64 slots + eviction so direct joiners are never locked out)
    const sybilVictim = await createRoomSigner('victimSyb');
    let acceptedSybils = 0;
    for (let s = 0; s < 196; s++) {
      const syb = await createRoomSigner(`syb${s}`);
      const sm = await syb.signDone('campS', s, `syb${s}`, 'r');
      if (await sybilVictim.verifyDone('forwarderM', 'campS', { id: 'campS', i: s, peer: `syb${s}`, ...sm, result: 'r' })) acceptedSybils++;
    }
    expect(acceptedSybils).toBe(192);
    // Honest direct joiner STILL succeeds immediately after forwarded cap is exhausted!
    const honestJoiner = await createRoomSigner('honestJoin1');
    const hjMsg = await honestJoiner.signDone('campS', 200, 'honestJoin1', 'r');
    expect(await sybilVictim.verifyDone('honestJoin1', 'campS', { id: 'campS', i: 200, peer: 'honestJoin1', ...hjMsg, result: 'r' })).toBe(true);

    // Out-of-box adjacent-pocket pose (+6 A shift puts heavy atoms outside 30 A box, even though centroid was inside old +12 A margin) rejected
    const overhang = Float32Array.from(p0.xyz.flat());
    for (let k = 0; k < overhang.length; k += 3) overhang[k] += 13.0; // max x was 13.87 -> 26.87 > 10 + 15.25 = 25.25 (while centroid ~20 < 10 + 15 + 12)
    expect(v.verify(0, {
      engine: 'wasm-mt',
      secs: 1.0,
      ligand: parsedLig.ligand,
      poses: [{ coords: overhang, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    })).toBe(false);

    // Restored ligand missing `.ad` at runtime (e.g. legacy JSON session) exports valid SDF and PDBQT without throwing
    const noAdLig = { ...parsedLig.ligand, atoms: parsedLig.ligand.atoms.map(({ ad: _ad, ...rest }) => rest) };
    const noAdRow = [{
      name: 'noAd',
      smiles: 'CCO',
      ligand: noAdLig,
      poses: [{ coords: Float32Array.from(p0.xyz.flat()), affinity: -7.1, rmsdLower: 0, rmsdUpper: 0 }],
      secs: 1,
      device: 'this computer',
      source: 'CPU',
      status: '1 modes',
    }] as unknown as Parameters<typeof buildPosesSdf>[0];
    expect(buildPosesSdf(noAdRow)).toContain('V2000');
    expect(buildPosesPdbqt(noAdRow)).toContain('MODEL 1');

    // Pose-0 self-overlapping torsion fold (high intra[0] = +13.49 kcal/mol canceling in totals[0] - bestIntra) must be rejected
    const clashPose = ref.poses.find((p) => p.name === 'golden1_multitors')!;
    const clashCoords = Float32Array.from(clashPose.xyz.flat());
    expect(v.verify(0, {
      engine: 'wasm-mt',
      secs: 1.0,
      ligand: parsedLig.ligand,
      poses: [{ coords: clashCoords, affinity: clashPose.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    })).toBe(false);

    // Zero false rejections on all 300 real docked poses in example-session.json under tightened pose-0 strain & box bounds
    const exState = decodeState(JSON.parse(readFileSync(new URL('../../public/example-session.json', import.meta.url), 'utf8')));
    const exV = createResultVerifier(
      exState.receptor,
      exState.rows.map((r) => r.mol!),
      exState.box,
      exState.numModes,
    );
    let exChecked = 0, exRejected = 0;
    for (let idx = 0; idx < exState.rows.length; idx++) {
      const row = exState.rows[idx];
      if (!row.poses.length || !row.ligand) continue;
      exChecked++;
      const canonLig = exV.canonicalLigand(idx, row.ligand);
      const sameTypes = canonLig.atoms.every((a, k) => a.type === row.ligand!.atoms[k]?.type);
      const poses = sameTypes ? row.poses : exV.canonicalPoses(idx, row.poses);
      if (!exV.verify(idx, { engine: 'wasm-mt', secs: row.secs ?? 1, ligand: canonLig, poses })) exRejected++;
    }
    expect(exChecked).toBe(300);
    expect(exRejected).toBe(0);

    // Verification ordering: physically invalid signed `done` frames must NEVER consume signer author slots or block honest forwarded peers
    const orderVictimSigner = await createRoomSigner('orderVictim');
    const sentMsgs: Array<{ to: string | null; msg: unknown }> = [];
    const orderTransport: Transport = {
      me: 'orderVictim',
      peers: () => ['malPeer', 'honestRelay'],
      send: (to, msg) => sentMsgs.push({ to, msg }),
    };
    const orderJoin = await host(JSON.stringify({ dummy: 1 }));
    const orderShare = share<unknown>(orderTransport, orderJoin, 5, {
      ready: () => 5,
      ok: (_i, r) => r === 'valid-pose',
      result: () => {},
    }, orderVictimSigner);
    for (let s = 0; s < 200; s++) {
      const fake = await createRoomSigner(`fakeOff${s}`);
      const sig = await fake.signDone(orderJoin.id, 0, `fakeOff${s}`, 'bogus-unphysical-pose');
      await orderShare.message('malPeer', { t: 'done', id: orderJoin.id, i: 0, peer: `fakeOff${s}`, ...sig, result: 'bogus-unphysical-pose' });
    }
    const honestOff = await createRoomSigner('honestOff1');
    const honestSig = await honestOff.signDone(orderJoin.id, 0, 'honestOff1', 'valid-pose');
    await orderShare.message('honestRelay', { t: 'done', id: orderJoin.id, i: 0, peer: 'honestOff1', ...honestSig, result: 'valid-pose' });
    expect(orderShare.campaign?.done[0]?.peer).toBe('honestOff1');
  }, 30000);
});
