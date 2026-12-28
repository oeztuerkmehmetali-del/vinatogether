#!/usr/bin/env python3
"""
Cryptographically hardened zero-retention NIP-01 ephemeral WebSocket signaling relay for VinaTogether.
- Listens on 127.0.0.1:7777 behind Nginx TLS termination (/relay, /vinatogether/relay).
- Enforces HTTP Origin allowlisting (blocks cross-origin website abuse / CSWSH).
- Requires explicit non-empty `#x` signaling topics (>= 16 chars) and ephemeral kinds 20000..29999 on REQ (blocks wildcard wiretapping).
- Verifies exact NIP-01 SHA-256 event IDs AND BIP-340 secp256k1 Schnorr signatures on every EVENT (blocks cache poisoning & spoofing).
- Enforces IPv6 /64 prefix HMAC rate-limit bucketing, JSON nesting depth caps, idle/unsubscribed socket timeouts, per-IP cache quotas,
  and 2 s fanout send timeouts; zero bytes or IP addresses ever touch disk.
"""
from __future__ import annotations

import asyncio
import base64
import collections
import ctypes
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import signal
import time
from dataclasses import dataclass, field
from typing import Any

import websockets

HOST = os.environ.get("RELAY_HOST", "127.0.0.1")
PORT = int(os.environ.get("RELAY_PORT", "7777"))
DEFAULT_ORIGINS = "https://vinatogether.192-52-42-129.sslip.io"
ALLOWED_ORIGINS = frozenset(
    o.strip().rstrip("/").lower()
    for o in os.environ.get("RELAY_ALLOWED_ORIGINS", DEFAULT_ORIGINS).split(",")
    if o.strip()
)
ALLOW_EMPTY_ORIGIN = os.environ.get("RELAY_ALLOW_EMPTY_ORIGIN", "0") == "1"
TURN_HTTP_PORT = int(os.environ.get("TURN_HTTP_PORT", "7778"))
TURN_SHARED_SECRET = os.environ.get("TURN_SHARED_SECRET", "").strip()
TURN_URLS = [u.strip() for u in os.environ.get("TURN_URLS", "").split(",") if u.strip()]
TURN_TTL_S = int(os.environ.get("TURN_TTL_S", "900"))
TURN_REQUIRE_AUTH = os.environ.get("TURN_REQUIRE_AUTH", "1").strip().lower() not in ("0", "false", "no")
TURN_POW_BITS = int(os.environ.get("TURN_POW_BITS", "16"))

MAX_FRAME_BYTES = 32_768
MAX_CONTENT_CHARS = 16_384
MAX_JSON_DEPTH = 16
MAX_CLIENTS = 1024
MAX_PER_IP = int(os.environ.get("RELAY_MAX_PER_IP", "64"))
MAX_SUBS_PER_CLIENT = 8
MAX_TOPICS_PER_FILTER = 250
MIN_TOPIC_LEN = 16
MAX_FILTERS_PER_REQ = 4
MAX_FANOUT_PER_EVENT = 64
RATE_WINDOW_S = 10.0
RATE_MAX_MSGS = 120
IP_RATE_MAX_MSGS = 2400
IP_RATE_MAX_EVENTS = 640
IP_RATE_MAX_TURN = 128
CACHE_TTL_S = 90
CACHE_MAX_ITEMS = 1024
CACHE_MAX_PER_IP = 512
TURN_NONCE_TTL_S = 120
TURN_NONCE_MAX = 4096
CLOCK_SKEW_S = 300
UNSUBSCRIBED_TIMEOUT_S = 15.0
IDLE_RECV_TIMEOUT_S = 180.0
SEND_TIMEOUT_S = 2.0

BOOT_SECRET = secrets.token_bytes(32)
HEX64_RE = re.compile(r"\A[0-9a-f]{64}\Z")
HEX128_RE = re.compile(r"\A[0-9a-f]{128}\Z")

# --- BIP-340 secp256k1 Schnorr verifier (C libsecp256k1 fast path ~0.06 ms/sig; pure-Python fallback ~60 ms/sig, disabled unless RELAY_ALLOW_PURE_PYTHON=1) ---
def _init_c_schnorr():
    for soname in ("libsecp256k1.so.2", "libsecp256k1.so.1", "libsecp256k1.so"):
        try:
            lib = ctypes.CDLL(soname)
            lib.secp256k1_context_create.argtypes = [ctypes.c_uint]
            lib.secp256k1_context_create.restype = ctypes.c_void_p
            lib.secp256k1_xonly_pubkey_parse.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
            lib.secp256k1_xonly_pubkey_parse.restype = ctypes.c_int
            lib.secp256k1_schnorrsig_verify.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p
            ]
            lib.secp256k1_schnorrsig_verify.restype = ctypes.c_int
            ctx = lib.secp256k1_context_create(0x0101)
            if not ctx:
                continue
            # Self-test against official BIP-340 Test Vector 0 (positive + 1-bit flipped negative) before enabling
            pk0 = bytes.fromhex("F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9")
            m0 = b"\x00" * 32
            s0 = bytes.fromhex(
                "E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA8215"
                "25F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0"
            )
            xpk = ctypes.create_string_buffer(64)
            if (
                lib.secp256k1_xonly_pubkey_parse(ctx, xpk, pk0) == 1
                and lib.secp256k1_schnorrsig_verify(ctx, s0, m0, 32, xpk) == 1
                and lib.secp256k1_schnorrsig_verify(ctx, s0[:-1] + bytes([s0[-1] ^ 1]), m0, 32, xpk) == 0
            ):
                def _verify_c(pub_b: bytes, msg_b: bytes, sig_b: bytes) -> bool:
                    buf = ctypes.create_string_buffer(64)
                    return (
                        lib.secp256k1_xonly_pubkey_parse(ctx, buf, pub_b) == 1
                        and lib.secp256k1_schnorrsig_verify(ctx, sig_b, msg_b, 32, buf) == 1
                    )
                return _verify_c
        except Exception:
            continue
    return None


_VERIFY_C_SCHNORR = _init_c_schnorr()
ALLOW_PURE_PYTHON = os.environ.get("RELAY_ALLOW_PURE_PYTHON", "").strip().lower() in ("1", "true", "yes")


def ensure_schnorr_backend(c_verifier=_VERIFY_C_SCHNORR, allow_pure_python: bool = ALLOW_PURE_PYTHON) -> None:
    if c_verifier is None and not allow_pure_python:
        raise SystemExit(
            "FATAL: libsecp256k1 not found; install libsecp256k1 or set RELAY_ALLOW_PURE_PYTHON=1 "
            "to enable the ~60 ms/sig pure-Python fallback."
        )
_P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
_G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)
_BIP340_TAG = hashlib.sha256(b"BIP0340/challenge").digest()
_BIP340_PREFIX = _BIP340_TAG + _BIP340_TAG


def _point_add(p1: tuple[int, int] | None, p2: tuple[int, int] | None) -> tuple[int, int] | None:
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    x1, y1 = p1
    x2, y2 = p2
    if x1 == x2:
        if y1 != y2 or y1 == 0:
            return None
        lam = (3 * x1 * x1 * pow(2 * y1, _P - 2, _P)) % _P
    else:
        lam = ((y2 - y1) * pow((x2 - x1) % _P, _P - 2, _P)) % _P
    x3 = (lam * lam - x1 - x2) % _P
    return (x3, (lam * (x1 - x3) - y1) % _P)


def _point_mul(pt: tuple[int, int], k: int) -> tuple[int, int] | None:
    res: tuple[int, int] | None = None
    addend: tuple[int, int] | None = pt
    while k > 0:
        if k & 1:
            res = _point_add(res, addend)
        addend = _point_add(addend, addend)
        k >>= 1
    return res


def verify_bip340_schnorr(pubkey_hex: str, msg_id_hex: str, sig_hex: str) -> bool:
    try:
        pub_b = bytes.fromhex(pubkey_hex)
        msg_b = bytes.fromhex(msg_id_hex)
        sig_b = bytes.fromhex(sig_hex)
        if len(pub_b) != 32 or len(msg_b) != 32 or len(sig_b) != 64:
            return False
        if _VERIFY_C_SCHNORR is not None:
            return _VERIFY_C_SCHNORR(pub_b, msg_b, sig_b)
        px = int.from_bytes(pub_b, "big")
        if px >= _P:
            return False
        c = (pow(px, 3, _P) + 7) % _P
        py = pow(c, (_P + 1) // 4, _P)
        if pow(py, 2, _P) != c:
            return False
        if py & 1:
            py = _P - py
        r = int.from_bytes(sig_b[:32], "big")
        s = int.from_bytes(sig_b[32:], "big")
        if r >= _P or s >= _N:
            return False
        e = int.from_bytes(hashlib.sha256(_BIP340_PREFIX + sig_b[:32] + pub_b + msg_b).digest(), "big") % _N
        pt_r = _point_add(_point_mul(_G, s), _point_mul((px, _P - py), e))
        return pt_r is not None and (pt_r[1] & 1) == 0 and pt_r[0] == r
    except Exception:
        return False


def compute_nip01_id(pubkey: str, created_at: int, kind: int, tags: list[list[str]], content: str) -> str | None:
    try:
        serialized = json.dumps([0, pubkey, created_at, kind, tags, content], separators=(",", ":"), ensure_ascii=False)
        return hashlib.sha256(serialized.encode("utf-8", "strict")).hexdigest()
    except (UnicodeEncodeError, ValueError, TypeError):
        return None


def ip_rate_bucket(raw_ip: str) -> bytes:
    """Normalizes IPv6 addresses to /64 prefixes and returns an ephemeral HMAC-SHA256 digest (zero IP retained)."""
    try:
        addr = ipaddress.ip_address(raw_ip.strip())
        if isinstance(addr, ipaddress.IPv6Address):
            if addr.ipv4_mapped is not None:
                norm = addr.ipv4_mapped.packed
            else:
                net = ipaddress.IPv6Network((addr, 64), strict=False)
                norm = net.network_address.packed[:8]
        else:
            norm = addr.packed
    except ValueError:
        norm = raw_ip.encode("utf-8", errors="ignore")[:64]
    return hmac.digest(BOOT_SECRET, norm, "sha256")[:16]


def json_depth_ok(raw: str, max_depth: int = MAX_JSON_DEPTH) -> bool:
    """Fast single-pass bracket nesting check outside JSON strings before calling json.loads."""
    depth = 0
    in_str = False
    esc = False
    for ch in raw:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "[" or ch == "{":
                depth += 1
                if depth > max_depth:
                    return False
            elif ch == "]" or ch == "}":
                depth = max(0, depth - 1)
    return True


@dataclass
class SubFilter:
    kinds: frozenset[int]
    topics: frozenset[str]
    since: int


@dataclass(eq=False)
class ClientState:
    ws: Any
    ip_bucket: bytes
    connected_at: float
    has_activity: bool = False
    subs: dict[str, list[SubFilter]] = field(default_factory=dict)
    timestamps: collections.deque[float] = field(default_factory=collections.deque)

    def allow_rate(self, now: float) -> bool:
        cutoff = now - RATE_WINDOW_S
        while self.timestamps and self.timestamps[0] <= cutoff:
            self.timestamps.popleft()
        if len(self.timestamps) >= RATE_MAX_MSGS:
            return False
        self.timestamps.append(now)
        return True


clients: set[ClientState] = set()
ip_counts: collections.Counter[bytes] = collections.Counter()
ip_msg_times: collections.OrderedDict[bytes, collections.deque[float]] = collections.OrderedDict()
ip_event_times: collections.OrderedDict[bytes, collections.deque[float]] = collections.OrderedDict()
ip_turn_times: collections.OrderedDict[bytes, collections.deque[float]] = collections.OrderedDict()
IP_RATE_MAX_BUCKETS = 16384
_last_rate_sweep = 0.0


def _sweep_rate_stores(now: float) -> None:
    global _last_rate_sweep
    if now - _last_rate_sweep < 30.0:
        return
    _last_rate_sweep = now
    cutoff = now - RATE_WINDOW_S
    for st in (ip_msg_times, ip_event_times, ip_turn_times):
        stale = [b for b, dq in st.items() if not dq or dq[-1] <= cutoff]
        for b in stale:
            st.pop(b, None)


def allow_ip_window(store: collections.OrderedDict[bytes, collections.deque[float]], bucket: bytes, now: float, cap: int) -> bool:
    _sweep_rate_stores(now)
    dq = store.get(bucket)
    cutoff = now - RATE_WINDOW_S
    if dq is not None:
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if not dq:
            store.pop(bucket, None)
            dq = None
    if dq is None:
        while len(store) >= IP_RATE_MAX_BUCKETS:
            store.popitem(last=False)
        dq = collections.deque()
        store[bucket] = dq
    else:
        store.move_to_end(bucket)
    if len(dq) >= cap:
        return False
    dq.append(now)
    return True
# Key: (pubkey, topic) -> (expires_at, ip_bucket, kind, created_at, topic, event_dict)
recent_cache: collections.OrderedDict[tuple[str, str], tuple[float, bytes, int, int, str, dict[str, Any]]] = (
    collections.OrderedDict()
)
cache_ip_counts: collections.Counter[bytes] = collections.Counter()


def _pop_cache_key(key: tuple[str, str]) -> None:
    entry = recent_cache.pop(key, None)
    if entry is not None:
        b = entry[1]
        cache_ip_counts[b] -= 1
        if cache_ip_counts[b] <= 0:
            cache_ip_counts.pop(b, None)


def prune_cache(now: float) -> None:
    stale = [k for k, v in recent_cache.items() if v[0] <= now]
    for k in stale:
        _pop_cache_key(k)
    while len(recent_cache) > CACHE_MAX_ITEMS:
        oldest_key = next(iter(recent_cache))
        _pop_cache_key(oldest_key)


def match_filters(filters: list[SubFilter], kind: int, created_at: int, topics: list[str]) -> bool:
    for flt in filters:
        if created_at < flt.since:
            continue
        if kind not in flt.kinds:
            continue
        if not any(t in flt.topics for t in topics):
            continue
        return True
    return False


def parse_filters(raw_filters: list[Any]) -> list[SubFilter] | None:
    """Requires explicit non-empty ephemeral `kinds` (20000..29999) AND non-empty `#x` topics (>= 16 chars)."""
    if not raw_filters or len(raw_filters) > MAX_FILTERS_PER_REQ:
        return None
    out: list[SubFilter] = []
    for rf in raw_filters:
        if not isinstance(rf, dict):
            return None
        kinds_raw = rf.get("kinds")
        if not isinstance(kinds_raw, list) or not (1 <= len(kinds_raw) <= MAX_TOPICS_PER_FILTER):
            return None
        if not all(isinstance(k, int) and not isinstance(k, bool) and 20000 <= k < 30000 for k in kinds_raw):
            return None
        topics_raw = rf.get("#x")
        if not isinstance(topics_raw, list) or not (1 <= len(topics_raw) <= MAX_TOPICS_PER_FILTER):
            return None
        if not all(isinstance(t, str) and MIN_TOPIC_LEN <= len(t) <= 128 for t in topics_raw):
            return None
        since_raw = rf.get("since", 0)
        if not isinstance(since_raw, int) or isinstance(since_raw, bool) or since_raw < 0:
            return None
        out.append(SubFilter(kinds=frozenset(kinds_raw), topics=frozenset(topics_raw), since=since_raw))
    return out


def validate_event(ev: Any, now: float) -> tuple[dict[str, Any] | None, list[str], str]:
    if not isinstance(ev, dict):
        return None, [], "invalid: malformed event object"
    ev_id = ev.get("id")
    pubkey = ev.get("pubkey")
    sig = ev.get("sig")
    kind = ev.get("kind")
    created_at = ev.get("created_at")
    tags = ev.get("tags")
    content = ev.get("content")
    if not (isinstance(ev_id, str) and HEX64_RE.fullmatch(ev_id)):
        return None, [], "invalid: bad event id"
    if not (isinstance(pubkey, str) and HEX64_RE.fullmatch(pubkey)):
        return None, [], "invalid: bad pubkey"
    if not (isinstance(sig, str) and HEX128_RE.fullmatch(sig)):
        return None, [], "invalid: bad signature"
    if not (isinstance(kind, int) and not isinstance(kind, bool) and 20000 <= kind < 30000):
        return None, [], "blocked: ephemeral WebRTC signaling kinds 20000-29999 only"
    if not (isinstance(created_at, int) and not isinstance(created_at, bool)):
        return None, [], "invalid: bad timestamp"
    if abs(created_at - now) > CLOCK_SKEW_S:
        return None, [], "invalid: timestamp outside allowed skew"
    if not (isinstance(content, str) and len(content) <= MAX_CONTENT_CHARS):
        return None, [], "invalid: content too large"
    if not (isinstance(tags, list) and 1 <= len(tags) <= 16):
        return None, [], "invalid: bad tags"
    topics: list[str] = []
    for tag in tags:
        if not (isinstance(tag, list) and 1 <= len(tag) <= 4 and all(isinstance(s, str) and len(s) <= 128 for s in tag)):
            return None, [], "invalid: bad tag entry"
        if len(tag) >= 2 and tag[0] == "x" and len(tag[1]) >= MIN_TOPIC_LEN:
            topics.append(tag[1])
    if not topics:
        return None, [], "blocked: missing #x signaling topic tag (>= 16 chars)"
    if compute_nip01_id(pubkey, created_at, kind, tags, content) != ev_id:
        return None, [], "invalid: event id does not match NIP-01 SHA-256"
    if not verify_bip340_schnorr(pubkey, ev_id, sig):
        return None, [], "invalid: BIP-340 Schnorr signature verification failed"
    clean = {
        "id": ev_id,
        "pubkey": pubkey,
        "created_at": created_at,
        "kind": kind,
        "tags": tags,
        "content": content,
        "sig": sig,
    }
    return clean, topics, ""


async def safe_send(ws: Any, payload: list[Any]) -> None:
    try:
        await asyncio.wait_for(ws.send(json.dumps(payload, separators=(",", ":"))), timeout=SEND_TIMEOUT_S)
    except asyncio.TimeoutError:
        try:
            await ws.close(1008, "slow consumer")
        except Exception:
            pass
    except Exception:
        pass


def origin_allowed(headers: Any) -> bool:
    raw_origin = ""
    if hasattr(headers, "get"):
        raw_origin = headers.get("origin") or headers.get("Origin") or ""
    origin = raw_origin.strip().rstrip("/").lower()
    if not origin:
        return ALLOW_EMPTY_ORIGIN
    return origin in ALLOWED_ORIGINS


async def handle_client(ws: Any) -> None:
    headers = getattr(ws, "request_headers", None) or getattr(getattr(ws, "request", None), "headers", {}) or {}
    if not origin_allowed(headers):
        await ws.close(1008, "forbidden origin")
        return

    raw_ip = (
        (headers.get("x-real-ip") if hasattr(headers, "get") else None)
        or (ws.remote_address[0] if getattr(ws, "remote_address", None) else "127.0.0.1")
    )
    bucket = ip_rate_bucket(str(raw_ip))
    del raw_ip
    if len(clients) >= MAX_CLIENTS or ip_counts[bucket] >= MAX_PER_IP:
        await ws.close(1013, "relay busy")
        return

    state = ClientState(ws=ws, ip_bucket=bucket, connected_at=time.time())
    clients.add(state)
    ip_counts[bucket] += 1
    try:
        while True:
            if state.subs or state.has_activity:
                timeout_s = IDLE_RECV_TIMEOUT_S
            else:
                timeout_s = state.connected_at + UNSUBSCRIBED_TIMEOUT_S - time.time()
                if timeout_s <= 0:
                    await ws.close(1000, "idle timeout")
                    break
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=timeout_s)
            except asyncio.TimeoutError:
                await ws.close(1000, "idle timeout")
                break
            now = time.time()
            if not state.allow_rate(now) or not allow_ip_window(ip_msg_times, bucket, now, IP_RATE_MAX_MSGS):
                await safe_send(ws, ["NOTICE", "rate-limited: slow down"])
                continue
            if not isinstance(raw, str) or len(raw) > MAX_FRAME_BYTES or not json_depth_ok(raw):
                continue
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            if not isinstance(msg, list) or not msg:
                continue
            mtype = msg[0]
            if mtype == "REQ" and len(msg) >= 3 and isinstance(msg[1], str) and 1 <= len(msg[1]) <= 128:
                sub_id = msg[1]
                if sub_id not in state.subs and len(state.subs) >= MAX_SUBS_PER_CLIENT:
                    await safe_send(ws, ["CLOSED", sub_id, "rate-limited: too many subscriptions"])
                    continue
                flts = parse_filters(msg[2:])
                if flts is None:
                    await safe_send(ws, ["CLOSED", sub_id, "blocked: explicit #x topic and ephemeral kinds 20000-29999 required"])
                    continue
                state.subs[sub_id] = flts
                state.has_activity = True
                prune_cache(now)
                for _exp, _bkt, c_kind, c_ts, c_topic, c_ev in list(recent_cache.values()):
                    if match_filters(flts, c_kind, c_ts, [c_topic]):
                        await safe_send(ws, ["EVENT", sub_id, c_ev])
                await safe_send(ws, ["EOSE", sub_id])
            elif mtype == "CLOSE" and len(msg) == 2 and isinstance(msg[1], str):
                state.subs.pop(msg[1], None)
            elif mtype == "EVENT" and len(msg) == 2:
                ev_id_hint = msg[1].get("id", "") if isinstance(msg[1], dict) and isinstance(msg[1].get("id"), str) else ""
                if not allow_ip_window(ip_event_times, bucket, now, IP_RATE_MAX_EVENTS):
                    if ev_id_hint:
                        await safe_send(ws, ["OK", ev_id_hint[:64], False, "rate-limited: too many events"])
                    continue
                clean, topics, err = validate_event(msg[1], now)
                if clean is None:
                    if ev_id_hint:
                        await safe_send(ws, ["OK", ev_id_hint[:64], False, err])
                    continue
                state.has_activity = True
                prune_cache(now)
                primary_topic = topics[0]
                key = (clean["pubkey"], primary_topic)
                if key in recent_cache:
                    _pop_cache_key(key)
                if cache_ip_counts[bucket] < CACHE_MAX_PER_IP:
                    recent_cache[key] = (now + CACHE_TTL_S, bucket, clean["kind"], clean["created_at"], primary_topic, clean)
                    recent_cache.move_to_end(key)
                    cache_ip_counts[bucket] += 1
                    prune_cache(now)
                await safe_send(ws, ["OK", clean["id"], True, ""])
                fanout = []
                for peer in list(clients):
                    if peer is state:
                        continue
                    for sub_id, flts in peer.subs.items():
                        if match_filters(flts, clean["kind"], clean["created_at"], topics):
                            fanout.append(safe_send(peer.ws, ["EVENT", sub_id, clean]))
                            break
                    if len(fanout) >= MAX_FANOUT_PER_EVENT:
                        break
                if fanout:
                    await asyncio.gather(*fanout, return_exceptions=True)
    except Exception:
        pass
    finally:
        clients.discard(state)
        ip_counts[bucket] -= 1
        if ip_counts[bucket] <= 0:
            ip_counts.pop(bucket, None)
        # Retain ip_msg_times / ip_event_times across disconnects so reconnect churn cannot bypass /64 rate limits.


_turn_nonces: collections.OrderedDict[str, float] = collections.OrderedDict()


def verify_turn_auth(header: str, now: float | None = None, pow_bits: int = TURN_POW_BITS) -> bool:
    """Verifies room-scoped BIP-340 Schnorr + SHA-256 PoW token (`pubkey:ts:nonce:roomTag:sig`) with replay guard."""
    if not header or len(header) > 320:
        return False
    parts = header.strip().split(":")
    if len(parts) != 5:
        return False
    pub_hex, ts_s, nonce, room_tag, sig_hex = parts
    if not (HEX64_RE.match(pub_hex) and HEX128_RE.match(sig_hex)):
        return False
    if not (1 <= len(nonce) <= 16 and re.fullmatch(r"[0-9a-f]+", nonce)):
        return False
    if not re.fullmatch(r"[0-9a-f]{16}", room_tag):
        return False
    try:
        ts = int(ts_s)
    except ValueError:
        return False
    t_now = time.time() if now is None else now
    if abs(t_now - ts) > 60:
        return False
    msg_bytes = hashlib.sha256(f"vt-turn:{pub_hex}:{ts}:{nonce}:{room_tag}".encode("ascii")).digest()
    if pow_bits > 0:
        top = int.from_bytes(msg_bytes[:4], "big")
        if (top >> (32 - min(24, pow_bits))) != 0:
            return False
    if not verify_bip340_schnorr(pub_hex, msg_bytes.hex(), sig_hex):
        return False
    # Prune expired nonces and reject replays
    while _turn_nonces and next(iter(_turn_nonces.values())) <= t_now:
        _turn_nonces.popitem(last=False)
    rk = f"{pub_hex[:16]}:{nonce}"
    if rk in _turn_nonces:
        return False
    while len(_turn_nonces) >= TURN_NONCE_MAX:
        _turn_nonces.popitem(last=False)
    _turn_nonces[rk] = t_now + TURN_NONCE_TTL_S
    return True


async def handle_turn_http(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """Issues short-lived (15 min) RFC-draft HMAC-SHA1 TURN credentials strictly to authenticated same-origin requests."""
    try:
        try:
            raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=2.0)
        except (asyncio.LimitOverrunError, asyncio.IncompleteReadError):
            writer.write(b"HTTP/1.1 431 Request Header Fields Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            return
        if len(raw) > 8192:
            writer.write(b"HTTP/1.1 431 Request Header Fields Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            return
        lines = raw.decode("latin-1", "replace").split("\r\n")
        req_line = lines[0].split()
        if len(req_line) < 2 or req_line[0] not in ("GET", "HEAD"):
            writer.write(b"HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, HEAD\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            return
        is_head = req_line[0] == "HEAD"
        hdrs: dict[str, str] = {}
        for ln in lines[1:]:
            if ":" in ln:
                k, v = ln.split(":", 1)
                hdrs[k.strip().lower()] = v.strip()
        origin = hdrs.get("origin", "").rstrip("/").lower()
        sfs = hdrs.get("sec-fetch-site", "").lower()
        host = hdrs.get("host", "").lower()
        host_origin = f"https://{host}" if host else ""
        if not (
            (origin and origin in ALLOWED_ORIGINS)
            or (not origin and sfs == "same-origin" and host_origin in ALLOWED_ORIGINS)
            or (not origin and ALLOW_EMPTY_ORIGIN)
        ):
            writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            return
        now = time.time()
        if TURN_REQUIRE_AUTH and not is_head and not verify_turn_auth(hdrs.get("x-turn-auth", ""), now):
            writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            return
        raw_ip = hdrs.get("x-real-ip", "127.0.0.1")
        bucket = ip_rate_bucket(raw_ip)
        del raw_ip
        if not allow_ip_window(ip_turn_times, bucket, now, IP_RATE_MAX_TURN):
            writer.write(b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            return
        expiry = int(now) + TURN_TTL_S
        username = f"{expiry}:{secrets.token_hex(4)}"
        cred = base64.b64encode(
            hmac.new(TURN_SHARED_SECRET.encode("utf-8"), username.encode("utf-8"), hashlib.sha1).digest()
        ).decode("ascii")
        body = json.dumps(
            {"iceServers": [{"urls": TURN_URLS, "username": username, "credential": cred}]},
            separators=(",", ":"),
        ).encode("utf-8")
        resp = (
            b"HTTP/1.1 200 OK\r\n"
            b"Content-Type: application/json; charset=utf-8\r\n"
            b"Cache-Control: no-store\r\n"
            + f"Content-Length: {len(body)}\r\n".encode("ascii")
            + b"Connection: close\r\n\r\n"
            + (b"" if is_head else body)
        )
        writer.write(resp)
        await writer.drain()
    except Exception:
        pass
    finally:
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def main() -> None:
    ensure_schnorr_backend()
    stop = asyncio.get_running_loop().create_future()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            asyncio.get_running_loop().add_signal_handler(sig, lambda: None if stop.done() else stop.set_result(None))
        except NotImplementedError:
            pass
    turn_srv = None
    if TURN_SHARED_SECRET and TURN_URLS:
        turn_srv = await asyncio.start_server(handle_turn_http, HOST, TURN_HTTP_PORT, limit=8192)
    try:
        async with websockets.serve(
            handle_client,
            HOST,
            PORT,
            max_size=MAX_FRAME_BYTES,
            max_queue=64,
            ping_interval=30,
            ping_timeout=20,
            compression=None,
            server_header=None,
        ):
            await stop
    finally:
        if turn_srv is not None:
            turn_srv.close()
            await turn_srv.wait_closed()


if __name__ == "__main__":
    asyncio.run(main())
