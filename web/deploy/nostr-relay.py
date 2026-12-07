#!/usr/bin/env python3
"""
Minimal zero-retention NIP-01 ephemeral WebSocket signaling relay for VinaTogether.
- Listens on 127.0.0.1:7777 behind Nginx TLS termination (/vinatogether/relay).
- Accepts ephemeral signaling events ONLY (NIP-01 kinds 20000..29999 with `#x` topic tags).
- Zero disk writes, zero database, zero IP logging; bounded 90 s in-memory announcement cache.
"""
from __future__ import annotations

import asyncio
import collections
import json
import os
import re
import signal
import time
from dataclasses import dataclass, field
from typing import Any

import websockets

HOST = os.environ.get("RELAY_HOST", "127.0.0.1")
PORT = int(os.environ.get("RELAY_PORT", "7777"))
MAX_FRAME_BYTES = 65_536
MAX_CONTENT_CHARS = 32_768
MAX_CLIENTS = 256
MAX_PER_IP = 16
MAX_SUBS_PER_CLIENT = 8
MAX_TOPICS_PER_FILTER = 250
MAX_FILTERS_PER_REQ = 4
RATE_WINDOW_S = 10.0
RATE_MAX_MSGS = 80
CACHE_TTL_S = 90
CACHE_MAX_ITEMS = 512
CLOCK_SKEW_S = 300

HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
HEX128_RE = re.compile(r"^[0-9a-f]{128}$")


@dataclass
class SubFilter:
    kinds: frozenset[int] | None
    topics: frozenset[str] | None
    since: int


@dataclass(eq=False)
class ClientState:
    ws: Any
    ip_hash: int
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
ip_counts: collections.Counter[int] = collections.Counter()
# Key: (pubkey, topic) -> (expires_at, kind, created_at, topic, event_dict)
recent_cache: collections.OrderedDict[tuple[str, str], tuple[float, int, int, str, dict[str, Any]]] = (
    collections.OrderedDict()
)


def prune_cache(now: float) -> None:
    stale = [k for k, v in recent_cache.items() if v[0] <= now]
    for k in stale:
        recent_cache.pop(k, None)
    while len(recent_cache) > CACHE_MAX_ITEMS:
        recent_cache.popitem(last=False)


def match_filters(filters: list[SubFilter], kind: int, created_at: int, topics: list[str]) -> bool:
    for flt in filters:
        if created_at < flt.since:
            continue
        if flt.kinds is not None and kind not in flt.kinds:
            continue
        if flt.topics is not None and not any(t in flt.topics for t in topics):
            continue
        return True
    return False


def parse_filters(raw_filters: list[Any]) -> list[SubFilter] | None:
    if not raw_filters or len(raw_filters) > MAX_FILTERS_PER_REQ:
        return None
    out: list[SubFilter] = []
    for rf in raw_filters:
        if not isinstance(rf, dict):
            return None
        kinds_raw = rf.get("kinds")
        kinds: frozenset[int] | None = None
        if kinds_raw is not None:
            if not isinstance(kinds_raw, list) or len(kinds_raw) > 32:
                return None
            if not all(isinstance(k, int) and not isinstance(k, bool) and 20000 <= k < 30000 for k in kinds_raw):
                return None
            kinds = frozenset(kinds_raw)
        topics_raw = rf.get("#x")
        topics: frozenset[str] | None = None
        if topics_raw is not None:
            if not isinstance(topics_raw, list) or len(topics_raw) > MAX_TOPICS_PER_FILTER:
                return None
            if not all(isinstance(t, str) and 1 <= len(t) <= 128 for t in topics_raw):
                return None
            topics = frozenset(topics_raw)
        since_raw = rf.get("since", 0)
        if not isinstance(since_raw, int) or isinstance(since_raw, bool) or since_raw < 0:
            return None
        out.append(SubFilter(kinds=kinds, topics=topics, since=since_raw))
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
    if not (isinstance(ev_id, str) and HEX64_RE.match(ev_id)):
        return None, [], "invalid: bad event id"
    if not (isinstance(pubkey, str) and HEX64_RE.match(pubkey)):
        return None, [], "invalid: bad pubkey"
    if not (isinstance(sig, str) and HEX128_RE.match(sig)):
        return None, [], "invalid: bad signature"
    if not (isinstance(kind, int) and not isinstance(kind, bool) and 20000 <= kind < 30000):
        return None, [], "blocked: ephemeral WebRTC signaling kinds 20000-29999 only"
    if not (isinstance(created_at, int) and not isinstance(created_at, bool)):
        return None, [], "invalid: bad timestamp"
    if abs(created_at - now) > CLOCK_SKEW_S:
        return None, [], "invalid: timestamp outside allowed skew"
    if not (isinstance(content, str) and len(content) <= MAX_CONTENT_CHARS):
        return None, [], "invalid: content too large"
    if not (isinstance(tags, list) and len(tags) <= 16):
        return None, [], "invalid: bad tags"
    topics: list[str] = []
    for tag in tags:
        if not (isinstance(tag, list) and 1 <= len(tag) <= 4 and all(isinstance(s, str) and len(s) <= 128 for s in tag)):
            return None, [], "invalid: bad tag entry"
        if len(tag) >= 2 and tag[0] == "x" and len(tag[1]) >= 1:
            topics.append(tag[1])
    if not topics:
        return None, [], "blocked: missing #x signaling topic tag"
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
        await ws.send(json.dumps(payload, separators=(",", ":")))
    except Exception:
        pass


async def handle_client(ws: Any) -> None:
    headers = getattr(ws, "request_headers", None) or getattr(getattr(ws, "request", None), "headers", {}) or {}
    raw_ip = headers.get("x-real-ip") or (ws.remote_address[0] if getattr(ws, "remote_address", None) else "local")
    # Ephemeral non-reversible in-memory hash bucket for per-source connection capping (no IP retained)
    ip_bucket = hash(raw_ip)
    del raw_ip
    if len(clients) >= MAX_CLIENTS or ip_counts[ip_bucket] >= MAX_PER_IP:
        await ws.close(1013, "relay busy")
        return

    state = ClientState(ws=ws, ip_hash=ip_bucket)
    clients.add(state)
    ip_counts[ip_bucket] += 1
    try:
        async for raw in ws:
            if not isinstance(raw, str) or len(raw) > MAX_FRAME_BYTES:
                continue
            now = time.time()
            if not state.allow_rate(now):
                await safe_send(ws, ["NOTICE", "rate-limited: slow down"])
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
                    await safe_send(ws, ["CLOSED", sub_id, "blocked: ephemeral kinds 20000-29999 only"])
                    continue
                state.subs[sub_id] = flts
                prune_cache(now)
                for _exp, c_kind, c_ts, c_topic, c_ev in list(recent_cache.values()):
                    if match_filters(flts, c_kind, c_ts, [c_topic]):
                        await safe_send(ws, ["EVENT", sub_id, c_ev])
                await safe_send(ws, ["EOSE", sub_id])
            elif mtype == "CLOSE" and len(msg) == 2 and isinstance(msg[1], str):
                state.subs.pop(msg[1], None)
            elif mtype == "EVENT" and len(msg) == 2:
                ev_id_hint = msg[1].get("id", "") if isinstance(msg[1], dict) and isinstance(msg[1].get("id"), str) else ""
                clean, topics, err = validate_event(msg[1], now)
                if clean is None:
                    if ev_id_hint:
                        await safe_send(ws, ["OK", ev_id_hint[:64], False, err])
                    continue
                prune_cache(now)
                for topic in topics[:4]:
                    key = (clean["pubkey"], topic)
                    recent_cache[key] = (now + CACHE_TTL_S, clean["kind"], clean["created_at"], topic, clean)
                    recent_cache.move_to_end(key)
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
                if fanout:
                    await asyncio.gather(*fanout, return_exceptions=True)
    except Exception:
        pass
    finally:
        clients.discard(state)
        ip_counts[ip_bucket] -= 1
        if ip_counts[ip_bucket] <= 0:
            ip_counts.pop(ip_bucket, None)


async def main() -> None:
    stop = asyncio.get_running_loop().create_future()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            asyncio.get_running_loop().add_signal_handler(sig, lambda: None if stop.done() else stop.set_result(None))
        except NotImplementedError:
            pass
    async with websockets.serve(
        handle_client,
        HOST,
        PORT,
        max_size=MAX_FRAME_BYTES,
        max_queue=32,
        ping_interval=30,
        ping_timeout=20,
        compression=None,
        server_header=None,
    ):
        await stop


if __name__ == "__main__":
    asyncio.run(main())
