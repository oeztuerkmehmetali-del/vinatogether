// Ephemeral per-room ECDSA P-256 author authentication for shared docking results.
// Binds every `done` message's tie-break identity (`author`) to a SHA-256 public-key fingerprint
// and verifies signatures across both direct broadcasts and `have`-forwarded catch-up messages,
// preventing peer-ID grinding and result spoofing without persistent cross-session tracking IDs.

export const MAX_ROOM_AUTHORS = 64;
export const MAX_FORWARDED_AUTHORS_PER_PEER = 8;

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

export interface RoomSigner {
  readonly author: string;
  readonly pub: string;
  signDone(campaignId: string, i: number, peer: string, result: unknown): Promise<DoneAuth>;
  verifyDone(from: string, campaignId: string, msg: SignedDoneLike): Promise<boolean>;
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
  if (typeof v === 'number') return Number.isFinite(v) ? JSON.stringify(v) : 'null';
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
export async function createRoomSigner(): Promise<RoomSigner> {
  const kp = await crypto.subtle.generateKey(ECDSA_KEY_PARAMS, false, ['sign', 'verify']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pub = toBase64Url(rawPub);
  const author = await authorFromRawPub(rawPub);

  const verifiedAuthors = new Map<string, { pub: string; key: CryptoKey }>();
  verifiedAuthors.set(author, { pub, key: kp.publicKey });
  const directAuthorByFrom = new Map<string, string>();
  const forwardedByFrom = new Map<string, Set<string>>();

  return {
    author,
    pub,
    async signDone(campaignId: string, i: number, peer: string, result: unknown): Promise<DoneAuth> {
      const msg = await payloadBytes(campaignId, i, peer, author, result);
      const sigBuf = await crypto.subtle.sign(ECDSA_SIGN_PARAMS, kp.privateKey, msg as BufferSource);
      return { author, pub, sig: toBase64Url(new Uint8Array(sigBuf)) };
    },
    async verifyDone(from: string, campaignId: string, m: SignedDoneLike): Promise<boolean> {
      if (!m || m.id !== campaignId || !Number.isInteger(m.i) || m.i < 0) return false;
      if (typeof m.author !== 'string' || !/^[0-9a-f]{24}$/.test(m.author)) return false;
      if (typeof m.pub !== 'string' || typeof m.sig !== 'string') return false;
      const sigBytes = fromBase64Url(m.sig);
      if (!sigBytes || sigBytes.byteLength !== 64) return false;

      // Enforce 1 pinned author key per direct WebRTC sender, and bounded forwarded author introductions
      if (m.peer === from) {
        const pinned = directAuthorByFrom.get(from);
        if (pinned && pinned !== m.author) return false;
      } else if (!verifiedAuthors.has(m.author)) {
        const intro = forwardedByFrom.get(from);
        if (intro && !intro.has(m.author) && intro.size >= MAX_FORWARDED_AUTHORS_PER_PEER) return false;
      }

      let cached = verifiedAuthors.get(m.author);
      if (cached) {
        if (cached.pub !== m.pub) return false;
      } else {
        if (verifiedAuthors.size >= MAX_ROOM_AUTHORS) return false;
        const pubBytes = fromBase64Url(m.pub);
        if (!pubBytes || pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) return false;
        if ((await authorFromRawPub(pubBytes)) !== m.author) return false;
        try {
          const copy = new Uint8Array(pubBytes.byteLength);
          copy.set(pubBytes);
          const key = await crypto.subtle.importKey('raw', copy, ECDSA_KEY_PARAMS, false, ['verify']);
          cached = { pub: m.pub, key };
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

      if (!verifiedAuthors.has(m.author)) verifiedAuthors.set(m.author, cached);
      if (m.peer === from) {
        if (!directAuthorByFrom.has(from) && directAuthorByFrom.size < 256) directAuthorByFrom.set(from, m.author);
      } else {
        let intro = forwardedByFrom.get(from);
        if (!intro && forwardedByFrom.size < 256) {
          intro = new Set<string>();
          forwardedByFrom.set(from, intro);
        }
        intro?.add(m.author);
      }
      return true;
    },
  };
}
