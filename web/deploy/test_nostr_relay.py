"""Unit tests for web/deploy/nostr-relay.py security invariants (R6-6)."""
from __future__ import annotations

import importlib.util
from pathlib import Path
import sys
import types
import pytest

RELAY_PATH = Path(__file__).resolve().parent / "nostr-relay.py"


def _load_relay():
    if "websockets" not in sys.modules:
        sys.modules["websockets"] = types.ModuleType("websockets")
    spec = importlib.util.spec_from_file_location("nostr_relay", RELAY_PATH)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["nostr_relay"] = mod
    spec.loader.exec_module(mod)
    return mod


relay = _load_relay()


def test_fail_closed_when_libsecp256k1_missing():
    with pytest.raises(SystemExit):
        relay.ensure_schnorr_backend(c_verifier=None, allow_pure_python=False)
    # Explicit override succeeds
    relay.ensure_schnorr_backend(c_verifier=None, allow_pure_python=True)


def test_bip340_official_vector_0_and_tamper():
    pk = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
    msg = "00" * 32
    sig = (
        "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca8215"
        "25f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0"
    )
    assert relay.verify_bip340_schnorr(pk, msg, sig) is True
    bad_sig = sig[:-2] + f"{int(sig[-2:], 16) ^ 1:02x}"
    assert relay.verify_bip340_schnorr(pk, msg, bad_sig) is False
    assert relay.verify_bip340_schnorr("zz" * 32, msg, sig) is False


def test_nip01_id_and_json_depth_and_ipv6_prefix_bucketing():
    eid = relay.compute_nip01_id("a" * 64, 1700000000, 20001, [["x", "room123456789012"]], "hi")
    assert eid is not None and len(eid) == 64
    assert relay.json_depth_ok("[" * 16 + "]" * 16, max_depth=16) is True
    assert relay.json_depth_ok("[" * 17 + "]" * 17, max_depth=16) is False
    # Brackets inside strings do not count toward nesting depth
    assert relay.json_depth_ok('{"k":"' + "[" * 40 + '"}', max_depth=4) is True
    # IPv6 hosts in the same /64 share one HMAC rate-limit bucket
    assert relay.ip_rate_bucket("2001:db8:1:2::1") == relay.ip_rate_bucket("2001:db8:1:2::beef")
    assert relay.ip_rate_bucket("2001:db8:1:2::1") != relay.ip_rate_bucket("2001:db8:1:3::1")


def test_documented_bounds():
    assert relay.MAX_FANOUT_PER_EVENT == 64
    assert relay.MAX_PER_IP >= 64
    assert relay.MIN_TOPIC_LEN == 16
    assert relay.MAX_JSON_DEPTH == 16
    assert relay.CACHE_TTL_S == 90


def test_turn_auth_verification_and_replay_guard():
    import hashlib, time
    # Missing or malformed auth fails closed
    assert relay.verify_turn_auth("") is False
    assert relay.verify_turn_auth("bad:header") is False
    # Valid BIP-340 signature on zero-PoW test vector (pow_bits=0 tests signature & replay path cleanly)
    # Use a deterministic private key (d=1 -> pubkey = G.x) to construct a valid BIP-340 signature
    p = relay._P
    n = relay._N
    gx, gy = relay._G
    d = 1 if (gy & 1) == 0 else (n - 1)
    pub_b = gx.to_bytes(32, "big")
    pub_hex = pub_b.hex()
    ts = int(time.time())
    room_tag = "0123456789abcdef"
    nonce = "1"
    # Find a nonce meeting 8-bit PoW
    for i in range(10000):
        cand = format(i, "x")
        msg = hashlib.sha256(f"vt-turn:{pub_hex}:{ts}:{cand}:{room_tag}".encode("ascii")).digest()
        if (int.from_bytes(msg[:4], "big") >> 24) == 0:
            nonce = cand
            break
    # Deterministic BIP-340 signing with k = 2 (even Y check)
    k = 2
    pt_r = relay._point_mul(relay._G, k)
    if pt_r[1] & 1:
        k = n - k
        pt_r = relay._point_mul(relay._G, k)
    r_b = pt_r[0].to_bytes(32, "big")
    e = int.from_bytes(hashlib.sha256(relay._BIP340_PREFIX + r_b + pub_b + msg).digest(), "big") % n
    s = (k + e * d) % n
    sig_hex = (r_b + s.to_bytes(32, "big")).hex()
    hdr = f"{pub_hex}:{ts}:{nonce}:{room_tag}:{sig_hex}"
    assert relay.verify_turn_auth(hdr, now=float(ts), pow_bits=8) is True
    # Immediate replay must be rejected
    assert relay.verify_turn_auth(hdr, now=float(ts), pow_bits=8) is False
    # Expired timestamp must be rejected
    assert relay.verify_turn_auth(hdr, now=float(ts + 120), pow_bits=8) is False
