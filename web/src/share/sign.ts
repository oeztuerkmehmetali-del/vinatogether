// Ephemeral per-room ECDSA P-256 author authentication for shared docking results.
// Binds every `done` message's tie-break identity (`author`) to a SHA-256 public-key fingerprint,
// enforces a strict 1-to-1 bijection between transport `peer` IDs and cryptographic `author` keys,
// blocks self-impersonation (`m.peer === selfPeerId`), and fails closed on bounded room quotas.
import { isPeerId } from './campaign';

export const MAX_ROOM_AUTHORS = 256;
export const MAX_FORWARDED_AUTHORS_PER_PEER = 192;
export const MAX_UNCONFIRMED_FORWARDED_AUTHORS = 192;

export interface DoneAuth {
  author: string;
  pub: string;
  sig: string;
}

export interface SignedDoneLike {
  id: string;
  i: number;
  peer: string;
  author?: string;
  pub?: string;
  sig?: string;
  result: unknown;
}

export type EvictAuthorCallback = (evictedAuthor: string, peer: string, replacementAuthor: string) => void;

export interface RoomSigner {
  readonly author: string;
  readonly pub: string;
  bindSelf(peerId: string, isConnectedPeer?: (peerId: string) => boolean): void;
  signDone(campaignId: string, i: number, peer: string, result: unknown): Promise<DoneAuth>;
  verifyDone(from: string, campaignId: string, msg: SignedDoneLike, onEvict?: EvictAuthorCallback, activeAuthors?: () => ReadonlySet<string>): Promise<boolean>;
}

const ENC = new TextEncoder();
const ECDSA_KEY_PARAMS: EcKeyGenParams & EcKeyImportParams = { name: 'ECDSA', namedCurve: 'P-256' };
const ECDSA_SIGN_PARAMS: EcdsaParams = { name: 'ECDSA', hash: 'SHA-256' };

const toBase64Url = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (s: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(s)) return null;
  try {
    const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};

const toHex = (buf: ArrayBuffer): string =>
  Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

/** Deterministic sorted-key JSON serialization so independent JS engines hash identical wire payloads identically. */
export function canonicalJson(v: unknown, depth = 0): string {
  if (depth > 32) throw new Error('payload nesting too deep');
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') return Number.isFinite(v) ? JSON.stringify(v === 0 ? 0 : v) : 'null';
  if (v instanceof Float32Array || v instanceof Uint32Array) {
    return `[${Array.from(v, (n) => (Number.isFinite(n) ? JSON.stringify(n === 0 ? 0 : n) : 'null')).join(',')}]`;
  }
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x, depth + 1)).join(',')}]`;
  if (typeof v === 'object') {
    const rec = v as Record<string, unknown>;
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k], depth + 1)}`).join(',')}}`;
  }
  return 'null';
}

async function payloadBytes(campaignId: string, i: number, peer: string, author: string, result: unknown): Promise<Uint8Array> {
  const resultHash = toHex(await crypto.subtle.digest('SHA-256', ENC.encode(canonicalJson(result))));
  return ENC.encode(`VinaTogether-done-v1\n${campaignId}\n${i}\n${peer}\n${author}\n${resultHash}`);
}

export async function authorFromRawPub(rawPub: Uint8Array): Promise<string> {
  const copy = new Uint8Array(rawPub.byteLength);
  copy.set(rawPub);
  return toHex(await crypto.subtle.digest('SHA-256', copy)).slice(0, 24);
}

/** Creates an ephemeral in-memory ECDSA P-256 signer + room author verifier (discarded when the room closes). */
export async function createRoomSigner(initialSelfPeerId?: string): Promise<RoomSigner> {
  const kp = await crypto.subtle.generateKey(ECDSA_KEY_PARAMS, false, ['sign', 'verify']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pub = toBase64Url(rawPub);
  const author = await authorFromRawPub(rawPub);

  let selfPeerId = initialSelfPeerId;
  let checkConnectedPeer: ((peerId: string) => boolean) | undefined;
  const verifiedAuthors = new Map<string, { pub: string; key: CryptoKey; peer: string }>();
  const peerToAuthor = new Map<string, string>();
  const confirmedDirectPeers = new Set<string>();
  const bindSelf = (peerId: string, isConnectedPeer?: (peerId: string) => boolean) => {
    if (isConnectedPeer) checkConnectedPeer = isConnectedPeer;
    if (!isPeerId(peerId)) return;
    selfPeerId = peerId;
    verifiedAuthors.set(author, { pub, key: kp.publicKey, peer: peerId });
    peerToAuthor.set(peerId, author);
    confirmedDirectPeers.add(peerId);
  };
  if (initialSelfPeerId) bindSelf(initialSelfPeerId);
  const directAuthorByFrom = new Map<string, string>();
  const forwardedByFrom = new Map<string, Set<string>>();
  let verifyQueue: Promise<unknown> = Promise.resolve();

  const countUnconfirmedForwarded = (): number => {
    let n = 0;
    for (const entry of verifiedAuthors.values()) {
      if (!confirmedDirectPeers.has(entry.peer)) n++;
    }
    return n;
  };

  const verifyDoneInner = async (from: string, campaignId: string, m: SignedDoneLike, onEvict?: EvictAuthorCallback, activeAuthors?: () => ReadonlySet<string>): Promise<boolean> => {
    if (!m || m.id !== campaignId || !Number.isInteger(m.i) || m.i < 0) return false;
    if (!isPeerId(from) || !isPeerId(m.peer)) return false;
    if (typeof m.author !== 'string' || !/^[0-9a-f]{24}$/.test(m.author)) return false;
    // Remote messages may never impersonate this browser's own transport ID or cryptographic author ID
    if (m.author === author) return false;
    if (selfPeerId && (from === selfPeerId || m.peer === selfPeerId)) return false;
    if (typeof m.pub !== 'string' || typeof m.sig !== 'string') return false;
    const sigBytes = fromBase64Url(m.sig);
    if (!sigBytes || sigBytes.byteLength !== 64 || toBase64Url(sigBytes) !== m.sig) return false;

    // Prevent third-party forwarded squatting on live connected peers: an active direct peer speaks for itself first
    const isDirect = m.peer === from;
    if (!isDirect && !confirmedDirectPeers.has(m.peer) && checkConnectedPeer?.(m.peer)) return false;

    // Enforce 1-to-1 bijection between `m.peer` and `m.author`, allowing an authoritative direct channel (`m.peer === from`)
    // to evict an unconfirmed third-party forwarded squat on `from` before `from` has ever spoken directly.
    const boundAuthor = peerToAuthor.get(m.peer);
    const evictUnconfirmedSquat = isDirect && !confirmedDirectPeers.has(from) && boundAuthor !== undefined && boundAuthor !== m.author;
    if (boundAuthor !== undefined && boundAuthor !== m.author && !evictUnconfirmedSquat) return false;
    const existingAuthor = verifiedAuthors.get(m.author);
    if (existingAuthor && (existingAuthor.peer !== m.peer || existingAuthor.pub !== m.pub)) return false;

    let evictOverflowAuthor: { author: string; peer: string } | null = null;
    // Fail-closed quotas: 1 direct author per sender `from`, bounded unconfirmed forwarded authors per `from` & per room
    if (isDirect) {
      const pinned = directAuthorByFrom.get(from);
      if (pinned !== undefined) {
        if (pinned !== m.author) return false;
      } else if (directAuthorByFrom.size >= MAX_ROOM_AUTHORS) {
        return false;
      }
    } else if (!existingAuthor) {
      const findIdleForwarded = (): { author: string; peer: string } | null => {
        if (!activeAuthors) return null;
        const active = activeAuthors();
        for (const [ea, ee] of verifiedAuthors) {
          if (!confirmedDirectPeers.has(ee.peer) && !active.has(ea)) return { author: ea, peer: ee.peer };
        }
        return null;
      };
      if (countUnconfirmedForwarded() >= MAX_UNCONFIRMED_FORWARDED_AUTHORS) {
        evictOverflowAuthor = findIdleForwarded();
        if (!evictOverflowAuthor) return false;
      }
      const intro = forwardedByFrom.get(from);
      if (intro) {
        if (!intro.has(m.author) && intro.size >= MAX_FORWARDED_AUTHORS_PER_PEER) return false;
      } else if (forwardedByFrom.size >= MAX_ROOM_AUTHORS) {
        return false;
      }
    }

    let cached = existingAuthor;
    if (!cached) {
      if (verifiedAuthors.size >= MAX_ROOM_AUTHORS && !evictUnconfirmedSquat && !evictOverflowAuthor) {
        if (!isDirect) return false;
        // Live direct peer overrides unconfirmed forwarded-only slot so forwarded Sybils can never lock out honest joiners
        for (const [ea, ee] of verifiedAuthors) {
          if (!confirmedDirectPeers.has(ee.peer)) { evictOverflowAuthor = { author: ea, peer: ee.peer }; break; }
        }
        if (!evictOverflowAuthor) return false;
      }
      const pubBytes = fromBase64Url(m.pub);
      if (!pubBytes || pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04 || toBase64Url(pubBytes) !== m.pub) return false;
      if ((await authorFromRawPub(pubBytes)) !== m.author) return false;
      try {
        const copy = new Uint8Array(pubBytes.byteLength);
        copy.set(pubBytes);
        const key = await crypto.subtle.importKey('raw', copy, ECDSA_KEY_PARAMS, false, ['verify']);
        cached = { pub: m.pub, key, peer: m.peer };
      } catch {
        return false;
      }
    }

    let data: Uint8Array;
    try {
      data = await payloadBytes(campaignId, m.i, m.peer, m.author, m.result);
    } catch {
      return false;
    }
    const sigCopy = new Uint8Array(sigBytes.byteLength);
    sigCopy.set(sigBytes);
    const ok = await crypto.subtle.verify(ECDSA_SIGN_PARAMS, cached.key, sigCopy, data as BufferSource).catch(() => false);
    if (!ok) return false;

    if (evictUnconfirmedSquat && boundAuthor !== undefined) {
      verifiedAuthors.delete(boundAuthor);
      for (const set of forwardedByFrom.values()) set.delete(boundAuthor);
      onEvict?.(boundAuthor, m.peer, m.author);
    }
    if (evictOverflowAuthor) {
      verifiedAuthors.delete(evictOverflowAuthor.author);
      if (peerToAuthor.get(evictOverflowAuthor.peer) === evictOverflowAuthor.author) peerToAuthor.delete(evictOverflowAuthor.peer);
      for (const set of forwardedByFrom.values()) set.delete(evictOverflowAuthor.author);
      onEvict?.(evictOverflowAuthor.author, evictOverflowAuthor.peer, '');
    }
    if (!existingAuthor) {
      verifiedAuthors.set(m.author, cached);
      peerToAuthor.set(m.peer, m.author);
    } else if (evictUnconfirmedSquat) {
      peerToAuthor.set(m.peer, m.author);
    }
    if (isDirect) {
      confirmedDirectPeers.add(from);
      directAuthorByFrom.set(from, m.author);
    } else if (!existingAuthor) {
      let intro = forwardedByFrom.get(from);
      if (!intro) {
        intro = new Set<string>();
        forwardedByFrom.set(from, intro);
      }
      intro.add(m.author);
    }
    return true;
  };

  return {
    author,
    pub,
    bindSelf,
    async signDone(campaignId: string, i: number, peer: string, result: unknown): Promise<DoneAuth> {
      const msg = await payloadBytes(campaignId, i, peer, author, result);
      const sigBuf = await crypto.subtle.sign(ECDSA_SIGN_PARAMS, kp.privateKey, msg as BufferSource);
      return { author, pub, sig: toBase64Url(new Uint8Array(sigBuf)) };
    },
    verifyDone(from: string, campaignId: string, m: SignedDoneLike, onEvict?: EvictAuthorCallback, activeAuthors?: () => ReadonlySet<string>): Promise<boolean> {
      const next = verifyQueue.then(() => verifyDoneInner(from, campaignId, m, onEvict, activeAuthors));
      verifyQueue = next.then(() => undefined, () => undefined);
      return next;
    },
  };
}
