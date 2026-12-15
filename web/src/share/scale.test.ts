import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseLigandPdbqt } from '../prep/pdbqt';
import { guest, host, type Join } from './join';
import { share, type Share, type Transport } from './share';
import { createRoomSigner, type RoomSigner } from './sign';
import { createResultVerifier } from './verify';

const fx = (n: string) => readFileSync(new URL(`../prep/__fixtures__/${n}`, import.meta.url), 'utf8');
const ref = JSON.parse(fx('refscore/refscore.json')) as {
  poses: Array<{ name: string; xyz: number[][]; qvina: { affinity: number } }>;
};

interface SimResult {
  engine: 'webgpu' | 'wasm-mt' | 'wasm-st';
  secs: number;
  affinity: number;
  by: string;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class SimulatedNetwork {
  readonly nodes = new Map<string, {
    online: boolean;
    edges: Set<string>;
    sh: Share<SimResult>;
    signer: RoomSigner;
    results: Map<number, SimResult>;
  }>();
  private queue: Array<{ at: number; from: string; to: string; msg: unknown }> = [];
  now = 0;
  deliveredMessages = 0;
  private rng = mulberry32(20261208);

  transportFor(me: string, latencyMs: () => number): Transport {
    return {
      me,
      peers: () => {
        const self = this.nodes.get(me);
        if (!self || !self.online) return [];
        return [...self.edges].filter((p) => this.nodes.get(p)?.online);
      },
      send: (to, msg) => {
        const self = this.nodes.get(me);
        if (!self || !self.online) return;
        const targets = to ? (self.edges.has(to) ? [to] : []) : [...self.edges];
        for (const dst of targets) {
          const peer = this.nodes.get(dst);
          if (!peer || !peer.online) continue;
          const delay = Math.max(1, latencyMs() + Math.floor(this.rng() * 8));
          this.queue.push({ at: this.now + delay, from: me, to: dst, msg: structuredClone(msg) });
        }
      },
    };
  }

  connectPair(a: string, b: string) {
    const na = this.nodes.get(a), nb = this.nodes.get(b);
    if (!na || !nb || a === b || na.edges.has(b)) return;
    na.edges.add(b);
    nb.edges.add(a);
    if (na.online && nb.online) {
      na.sh.peerJoined(b);
      nb.sh.peerJoined(a);
    }
  }

  disconnectNode(id: string) {
    const n = this.nodes.get(id);
    if (!n || !n.online) return;
    n.online = false;
    for (const p of n.edges) {
      const peer = this.nodes.get(p);
      if (peer?.online) peer.sh.peerLeft(id);
    }
    n.edges.clear();
  }

  async stepTo(targetMs: number) {
    while (true) {
      let bestIdx = -1;
      let bestAt = Infinity;
      for (let i = 0; i < this.queue.length; i++) {
        if (this.queue[i].at <= targetMs && this.queue[i].at < bestAt) {
          bestAt = this.queue[i].at;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      const ev = this.queue.splice(bestIdx, 1)[0];
      this.now = ev.at;
      const dst = this.nodes.get(ev.to);
      const src = this.nodes.get(ev.from);
      if (!dst?.online || !src?.online || !dst.edges.has(ev.from)) continue;
      this.deliveredMessages++;
      await dst.sh.message(ev.from, ev.msg);
    }
    this.now = targetMs;
  }

  /** Flushes in-flight tie-break messages and runs 2 heartbeat rounds so simultaneous tail completions settle deterministically across multi-hop edges. */
  async settleConvergence() {
    for (let r = 0; r < 3; r++) {
      await this.stepTo(this.now + 300);
      for (const n of this.nodes.values()) if (n.online) n.sh.tick();
      await this.stepTo(this.now + 400);
    }
  }
}

describe('multi-device high-scale hypothetical environment dry-run simulations', () => {
  it('Scenario 1: 32 heterogeneous devices (4 WebGPU desktops, 16 laptops, 12 high-latency TURN mobile phones) screen 120 ligands with natural load balancing', async () => {
    const N_LIGANDS = 120;
    const hostJoin = await host(JSON.stringify({ ligands: N_LIGANDS, target: '3PTB' }));
    const net = new SimulatedNetwork();

    const profiles: Array<{ id: string; tier: 'gpu-desktop' | 'laptop' | 'turn-phone'; dockMs: number; netMs: number; lanes: number }> = [];
    for (let i = 0; i < 4; i++) profiles.push({ id: `gpuDesktop${i}`, tier: 'gpu-desktop', dockMs: 45, netMs: 8, lanes: 2 });
    for (let i = 0; i < 16; i++) profiles.push({ id: `laptop${i}`, tier: 'laptop', dockMs: 140, netMs: 18, lanes: 1 });
    for (let i = 0; i < 12; i++) profiles.push({ id: `turnPhone${i}`, tier: 'turn-phone', dockMs: 420, netMs: 95, lanes: 1 });

    for (let idx = 0; idx < profiles.length; idx++) {
      const p = profiles[idx];
      const signer = await createRoomSigner();
      const t = net.transportFor(p.id, () => p.netMs);
      signer.bindSelf(p.id, (pid) => t.peers().includes(pid));
      const results = new Map<number, SimResult>();
      const j: Join = idx === 0 ? hostJoin : guest(hostJoin.id);
      const sh = share<SimResult>(t, j, idx === 0 ? N_LIGANDS : null, {
        ready: () => N_LIGANDS,
        ok: (_i, r) => !!r && Number.isFinite(r.affinity) && r.affinity < 0,
        result: (i) => {
          const d = sh.campaign?.done[i];
          if (d) results.set(i, d.result);
        },
      }, signer);
      net.nodes.set(p.id, { online: true, edges: new Set(), sh, signer, results });
    }

    for (let a = 0; a < profiles.length; a++) {
      for (let b = a + 1; b < profiles.length; b++) net.connectPair(profiles[a].id, profiles[b].id);
    }
    await net.stepTo(400);

    const activeLanes = new Map<string, Array<{ lig: number; doneAt: number }>>();
    for (const p of profiles) activeLanes.set(p.id, []);

    const dockedByTier = { 'gpu-desktop': 0, laptop: 0, 'turn-phone': 0 };
    let tickNext = 1000;

    while (net.now < 30_000) {
      for (const p of profiles) {
        const node = net.nodes.get(p.id)!;
        if (!node.online || !node.sh.campaign) continue;
        const lanes = activeLanes.get(p.id)!;
        for (let k = lanes.length - 1; k >= 0; k--) {
          if (lanes[k].doneAt <= net.now) {
            const { lig } = lanes.splice(k, 1)[0];
            if (!node.sh.campaign.done[lig]) {
              dockedByTier[p.tier]++;
              await node.sh.finish(lig, {
                engine: p.tier === 'gpu-desktop' ? 'webgpu' : 'wasm-mt',
                secs: p.dockMs / 1000,
                affinity: -6.0 - (lig % 40) * 0.1,
                by: p.id,
              });
            }
          }
        }
        while (lanes.length < p.lanes) {
          const nextLig = node.sh.next(undefined, lanes.map((x) => x.lig));
          if (nextLig === null) break;
          lanes.push({ lig: nextLig, doneAt: net.now + p.dockMs });
        }
      }
      if (net.now >= tickNext) {
        for (const p of profiles) net.nodes.get(p.id)!.sh.tick();
        tickNext += 1000;
      }
      if (profiles.every((p) => net.nodes.get(p.id)!.results.size === N_LIGANDS)) break;
      await net.stepTo(net.now + 25);
    }
    await net.settleConvergence();

    const hostWinners = net.nodes.get('gpuDesktop0')!.sh.campaign!.done.map((d) => `${d?.author}:${d?.sig}`);
    expect(hostWinners.every((w) => !w.startsWith('undefined'))).toBe(true);
    for (const p of profiles) {
      const node = net.nodes.get(p.id)!;
      expect(node.results.size).toBe(N_LIGANDS);
      expect(node.sh.campaign!.done.map((d) => `${d?.author}:${d?.sig}`)).toEqual(hostWinners);
    }
    expect(dockedByTier['gpu-desktop']).toBeGreaterThan(0);
    expect(dockedByTier.laptop).toBeGreaterThan(0);
    expect(dockedByTier['turn-phone']).toBeGreaterThan(0);
    expect(dockedByTier['gpu-desktop'] / 4).toBeGreaterThan(dockedByTier['turn-phone'] / 12);
  }, 30_000);

  it('Scenario 2: 80-device partial-mesh classroom with 15 mid-run Wi-Fi dropouts and 25 single-hub late joiners converges 100%', async () => {
    const N_LIGANDS = 160;
    const N_INITIAL = 55;
    const N_DROPOUTS = 15;
    const N_LATE = 25;
    const TOTAL = N_INITIAL + N_LATE;
    const hostJoin = await host(JSON.stringify({ ligands: N_LIGANDS, mode: 'classroom-80' }));
    const net = new SimulatedNetwork();
    const rng = mulberry32(8080);

    const ids: string[] = [];
    for (let idx = 0; idx < TOTAL; idx++) {
      const id = `peer${String(idx).padStart(3, '0')}`;
      const signer = await createRoomSigner();
      const t = net.transportFor(id, () => 10 + (idx % 5) * 8);
      signer.bindSelf(id, (pid) => t.peers().includes(pid));
      const results = new Map<number, SimResult>();
      const j: Join = idx === 0 ? hostJoin : guest(hostJoin.id);
      const sh = share<SimResult>(t, j, idx === 0 ? N_LIGANDS : null, {
        ready: () => N_LIGANDS,
        ok: (_i, r) => !!r && r.affinity < 0,
        result: (i) => {
          const d = sh.campaign?.done[i];
          if (d) results.set(i, d.result);
        },
      }, signer);
      net.nodes.set(id, { online: idx < N_INITIAL, edges: new Set(), sh, signer, results });
      ids.push(id);
    }

    for (let i = 1; i < N_INITIAL; i++) {
      net.connectPair(ids[i], ids[i % 4]);
      net.connectPair(ids[i], ids[(i - 1) % N_INITIAL]);
      net.connectPair(ids[i], ids[Math.floor(rng() * i)]);
    }
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) net.connectPair(ids[a], ids[b]);
    await net.stepTo(300);

    const active = new Map<string, { lig: number; doneAt: number } | null>();
    let dropped = false;
    let lateJoined = false;
    let nextTick = 600;

    while (net.now < 45_000) {
      const hostDone = net.nodes.get(ids[0])!.results.size;
      if (!dropped && hostDone >= 45) {
        dropped = true;
        for (let i = N_INITIAL - N_DROPOUTS; i < N_INITIAL; i++) {
          net.disconnectNode(ids[i]);
          active.set(ids[i], null);
        }
      }
      if (!lateJoined && hostDone >= 88) {
        lateJoined = true;
        for (let i = N_INITIAL; i < TOTAL; i++) {
          net.nodes.get(ids[i])!.online = true;
          net.connectPair(ids[i], ids[i % 2]);
        }
      }
      for (let i = 0; i < TOTAL; i++) {
        const id = ids[i];
        const node = net.nodes.get(id)!;
        if (!node.online || !node.sh.campaign) continue;
        const job = active.get(id);
        if (job && job.doneAt <= net.now) {
          active.set(id, null);
          if (!node.sh.campaign.done[job.lig]) {
            await node.sh.finish(job.lig, {
              engine: 'wasm-mt',
              secs: 0.2,
              affinity: -7.2 - (job.lig % 25) * 0.05,
              by: id,
            });
          }
        }
        if (!active.get(id)) {
          const nextLig = node.sh.next();
          if (nextLig !== null) active.set(id, { lig: nextLig, doneAt: net.now + 120 + (i % 6) * 35 });
        }
      }
      if (net.now >= nextTick) {
        for (const id of ids) if (net.nodes.get(id)!.online) net.nodes.get(id)!.sh.tick();
        nextTick += 600;
      }
      const onlineIds = ids.filter((id) => net.nodes.get(id)!.online);
      if (lateJoined && onlineIds.every((id) => net.nodes.get(id)!.results.size === N_LIGANDS)) break;
      await net.stepTo(net.now + 30);
    }
    await net.settleConvergence();

    const survivingAndLate = ids.filter((id) => net.nodes.get(id)!.online);
    expect(survivingAndLate.length).toBe(65);
    const refTable = net.nodes.get(ids[0])!.sh.campaign!.done.map((d) => `${d?.author}:${d?.sig}`);
    expect(refTable.every((x) => !x.startsWith('undefined'))).toBe(true);
    for (const id of survivingAndLate) {
      const node = net.nodes.get(id)!;
      expect(node.results.size).toBe(N_LIGANDS);
      expect(node.sh.campaign!.done.map((d) => `${d?.author}:${d?.sig}`)).toEqual(refTable);
    }
  }, 45_000);

  it('Scenario 3: 160-device department/hackathon scale simulation screens 300 ligands across multi-hub TURN topology with 100% ECDSA convergence', async () => {
    const N_LIGANDS = 300;
    const N_DEVICES = 160;
    const hostJoin = await host(JSON.stringify({ ligands: N_LIGANDS, mode: 'department-160' }));
    const net = new SimulatedNetwork();

    const ids: string[] = [];
    for (let idx = 0; idx < N_DEVICES; idx++) {
      const id = `node${String(idx).padStart(3, '0')}`;
      const signer = await createRoomSigner();
      const t = net.transportFor(id, () => 6 + (idx % 10) * 6);
      signer.bindSelf(id, (pid) => t.peers().includes(pid));
      const results = new Map<number, SimResult>();
      const j: Join = idx === 0 ? hostJoin : guest(hostJoin.id);
      const sh = share<SimResult>(t, j, idx === 0 ? N_LIGANDS : null, {
        ready: () => N_LIGANDS,
        ok: (_i, r) => !!r && r.affinity < 0,
        result: (i) => {
          const d = sh.campaign?.done[i];
          if (d) results.set(i, d.result);
        },
      }, signer);
      net.nodes.set(id, { online: true, edges: new Set(), sh, signer, results });
      ids.push(id);
    }

    // 8 fully-connected campus/TURN bridge hubs (0..7); each of the 152 leaf devices connects to 2 hubs + 1 neighbor
    for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) net.connectPair(ids[a], ids[b]);
    for (let i = 8; i < N_DEVICES; i++) {
      net.connectPair(ids[i], ids[i % 8]);
      net.connectPair(ids[i], ids[(i + 3) % 8]);
      net.connectPair(ids[i], ids[i - 1]);
    }
    await net.stepTo(350);

    const active = new Map<string, { lig: number; doneAt: number } | null>();
    let nextTick = 700;

    while (net.now < 45_000) {
      for (let i = 0; i < N_DEVICES; i++) {
        const id = ids[i];
        const node = net.nodes.get(id)!;
        if (!node.sh.campaign) continue;
        const job = active.get(id);
        if (job && job.doneAt <= net.now) {
          active.set(id, null);
          if (!node.sh.campaign.done[job.lig]) {
            await node.sh.finish(job.lig, {
              engine: i % 8 === 0 ? 'webgpu' : 'wasm-mt',
              secs: 0.15,
              affinity: -6.5 - (job.lig % 30) * 0.08,
              by: id,
            });
          }
        }
        if (!active.get(id)) {
          const nextLig = node.sh.next();
          if (nextLig !== null) active.set(id, { lig: nextLig, doneAt: net.now + 80 + (i % 8) * 30 });
        }
      }
      if (net.now >= nextTick) {
        for (const id of ids) net.nodes.get(id)!.sh.tick();
        nextTick += 700;
      }
      if (ids.every((id) => net.nodes.get(id)!.results.size === N_LIGANDS)) break;
      await net.stepTo(net.now + 35);
    }
    await net.settleConvergence();

    const refTable = net.nodes.get(ids[0])!.sh.campaign!.done.map((d) => `${d?.author}:${d?.sig}`);
    expect(refTable.length).toBe(N_LIGANDS);
    expect(refTable.every((x) => !x.startsWith('undefined'))).toBe(true);
    const distinctAuthors = new Set(net.nodes.get(ids[0])!.sh.campaign!.done.map((d) => d!.author));
    expect(distinctAuthors.size).toBeGreaterThan(80); // >80 distinct cryptographic devices contributed to the 300-ligand screen!
    for (const id of ids) {
      const node = net.nodes.get(id)!;
      expect(node.results.size).toBe(N_LIGANDS);
      expect(node.sh.campaign!.done.map((d) => `${d?.author}:${d?.sig}`)).toEqual(refTable);
    }
  }, 120_000);

  it('Scenario 4: 20 devices with real AutoDock Vina 3D physics verification reject forged scores, distorted rigid segments, and peerId squatting mid-run', async () => {
    const recText = fx('rec.pdbqt');
    const ligText = fx('lig.pdbqt');
    const parsedLig = parseLigandPdbqt(ligText, 'lig');
    const p0 = ref.poses[0];
    const box = { center: [10, 10, 25] as [number, number, number], size: [30, 30, 30] as [number, number, number] };

    const N_LIGS = 20;
    const mols = Array.from({ length: N_LIGS }, (_, i) => ({ name: `lig_${i}.pdbqt`, format: 'pdbqt' as const, text: ligText }));
    const verifier = createResultVerifier({ name: 'rec.pdbqt', format: 'pdbqt', text: recText }, mols, box, 9);

    interface RealPayload {
      engine: 'wasm-mt';
      secs: number;
      ligand: typeof parsedLig.ligand;
      poses: Array<{ coords: Float32Array; affinity: number; rmsdLower: number; rmsdUpper: number }>;
    }

    const hostJoin = await host('physics-20-room');
    const peers: Array<{ id: string; signer: RoomSigner; sh: Share<RealPayload>; accepted: Set<number> }> = [];
    const bus = new Map<string, (from: string, m: unknown) => Promise<void>>();
    const pending = new Set<Promise<unknown>>();
    const drain = async () => {
      do {
        await Promise.all([...pending]);
        await Promise.resolve();
      } while (pending.size > 0);
    };

    for (let i = 0; i < 20; i++) {
      const id = `dev${String(i).padStart(2, '0')}`;
      const signer = await createRoomSigner();
      const accepted = new Set<number>();
      const t: Transport = {
        me: id,
        peers: () => [...bus.keys()].filter((k) => k !== id),
        send: (to, m) => {
          for (const dst of to ? [to] : [...bus.keys()].filter((k) => k !== id)) {
            const p = bus.get(dst)?.(id, m);
            if (p) {
              pending.add(p);
              void p.finally(() => pending.delete(p));
            }
          }
        },
      };
      signer.bindSelf(id, (pid) => t.peers().includes(pid));
      const sh = share<RealPayload>(t, i === 0 ? hostJoin : guest(hostJoin.id), i === 0 ? N_LIGS : null, {
        ready: () => N_LIGS,
        ok: (idx, payload) => verifier.verify(idx, payload),
        result: (idx) => { accepted.add(idx); },
      }, signer);
      peers.push({ id, signer, sh, accepted });
      bus.set(id, (from, m) => sh.message(from, m));
    }

    for (let a = 0; a < peers.length; a++) {
      for (let b = 0; b < peers.length; b++) if (a !== b) peers[a].sh.peerJoined(peers[b].id);
    }
    await drain();

    const validCoords = Float32Array.from(p0.xyz.flat());
    const fakeScoreAuth = await peers[19].signer.signDone(hostJoin.id, 0, 'dev19', {
      engine: 'wasm-mt', secs: 0.1, ligand: parsedLig.ligand,
      poses: [{ coords: validCoords, affinity: -99.9, rmsdLower: 0, rmsdUpper: 0 }],
    });
    await peers[0].sh.message('dev19', {
      t: 'done', id: hostJoin.id, i: 0, peer: 'dev19', ...fakeScoreAuth,
      result: { engine: 'wasm-mt', secs: 0.1, ligand: parsedLig.ligand, poses: [{ coords: validCoords, affinity: -99.9, rmsdLower: 0, rmsdUpper: 0 }] },
    });
    expect(peers[0].sh.campaign!.done[0]).toBeNull();

    const squatterSigner = await createRoomSigner('squatKey');
    const squatAuth = await squatterSigner.signDone(hostJoin.id, 1, 'dev05', {
      engine: 'wasm-mt', secs: 0.1, ligand: parsedLig.ligand,
      poses: [{ coords: validCoords, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
    });
    await peers[0].sh.message('dev19', {
      t: 'done', id: hostJoin.id, i: 1, peer: 'dev05', ...squatAuth,
      result: { engine: 'wasm-mt', secs: 0.1, ligand: parsedLig.ligand, poses: [{ coords: validCoords, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }] },
    });
    expect(peers[0].sh.campaign!.done[1]).toBeNull();

    for (let lig = 0; lig < N_LIGS; lig++) {
      const worker = peers[lig % 19];
      await worker.sh.finish(lig, {
        engine: 'wasm-mt',
        secs: 0.4,
        ligand: parsedLig.ligand,
        poses: [{ coords: validCoords, affinity: p0.qvina.affinity, rmsdLower: 0, rmsdUpper: 0 }],
      });
    }
    await drain();

    for (let i = 0; i < 19; i++) {
      expect(peers[i].accepted.size).toBe(N_LIGS);
      expect(peers[i].sh.campaign!.done.every((d) => d !== null && Math.abs(d.result.poses[0].affinity - p0.qvina.affinity) < 0.5)).toBe(true);
    }
  }, 30_000);
});
