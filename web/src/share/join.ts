// Joining a shared campaign: a browser that opens the link has no inputs yet (receptor, ligands, settings).
// It asks one connected peer at a time for them and keeps only a copy whose SHA-256 equals the campaign id in the
// link, so a wrong or tampered copy from any peer is refused. Messages in, messages out; no network, no clock.

export type JoinMsg =
  | { t: 'want'; id: string }
  /** `text: null` = "I do not have them yet" (the peer asked is itself still joining) */
  | { t: 'inputs'; id: string; text: string | null };
export interface JoinOut { to: string; msg: JoinMsg }

export interface Join {
  /** campaign id = SHA-256 (hex) of the inputs text */
  id: string;
  text: string | null;
  asking: string | null;
  /** peers already asked in this round; cleared when every connected peer has been tried */
  tried: string[];
}

/** Hard cap on shared campaign inputs payload (32 MB UTF-8 bytes) so an oversized payload from a peer is dropped before hashing. */
export const MAX_INPUTS_CHARS = 32 * 1024 * 1024;
const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength;

export async function sha256(text: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The campaign's creator: holds the inputs, the id is derived from them. */
export const host = async (text: string): Promise<Join> => ({ id: await sha256(text), text, asking: null, tried: [] });
/** A browser that opened the link: knows only the id. */
export const guest = (id: string): Join => ({ id, text: null, asking: null, tried: [] });

/**
 * Call when a peer connects, a peer leaves, and on every timer tick (`timedOut` = the peer asked did not answer
 * in time). Asks the next peer when no request is open. `alive` = peers connected right now.
 */
export function ask(j: Join, alive: Iterable<string>, timedOut = false): JoinOut[] {
  if (j.text !== null) return [];
  const live = [...alive];
  if (j.asking !== null && live.includes(j.asking) && !timedOut) return [];
  j.asking = null;
  if (!live.length) return [];
  let next = live.find((p) => !j.tried.includes(p));
  if (next === undefined) { j.tried = []; next = live[0]; } // everyone tried: start over (a peer may have the inputs by now)
  j.tried.push(next);
  j.asking = next;
  return [{ to: next, msg: { t: 'want', id: j.id } }];
}

/** Applies a message from a connected peer. `ready` turns true once, when verified inputs have arrived. */
export async function receive(j: Join, from: string, m: JoinMsg, alive: Iterable<string>): Promise<{ ready: boolean; out: JoinOut[] }> {
  if (!m || typeof m !== 'object' || typeof m.id !== 'string' || m.id.length > 128 || m.id !== j.id || typeof from !== 'string' || !from || from.length > 64) return { ready: false, out: [] };
  if (m.t === 'want') return { ready: false, out: [{ to: from, msg: { t: 'inputs', id: j.id, text: j.text } }] };
  if (m.t !== 'inputs' || j.text !== null || (from !== j.asking && !j.tried.includes(from))) return { ready: false, out: [] };
  const good = typeof m.text === 'string' && m.text.length <= MAX_INPUTS_CHARS && utf8Bytes(m.text) <= MAX_INPUTS_CHARS && (await sha256(m.text)) === j.id;
  if (j.text !== null) return { ready: false, out: [] }; // state moved on while hashing
  if (good) { j.text = m.text; j.asking = null; j.tried = []; return { ready: true, out: [] }; }
  if (from !== j.asking) return { ready: false, out: [] }; // late bad/empty reply from a timed-out peer: keep current request open
  j.asking = null;
  // every connected peer tried: wait for the next timer tick, or two browsers that are both still joining ask each other without pause
  const live = [...alive];
  return { ready: false, out: live.some((p) => !j.tried.includes(p)) ? ask(j, live) : [] };
}

// The link: campaign id (also the room name) and a secret (room password; without it a browser cannot connect).
export const newSecret = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
export const makeLink = (base: string, id: string, secret: string) => `${base}#join=${id}.${secret}`;
export function parseLink(hash: string): { id: string; secret: string } | null {
  const m = /^#join=([0-9a-f]{64})\.([0-9a-f]{32})$/.exec(hash);
  return m ? { id: m[1], secret: m[2] } : null;
}
