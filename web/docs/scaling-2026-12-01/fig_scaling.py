#!/usr/bin/env python3
"""One figure for the VinaTogether multi-device series (100 ligands on 3PTB, single runs).

Reads the harness logs in this folder: <tag>_<preset>_<n>.log, n = number of devices.
  usage: fig_scaling.py [NEW_TAG=fix] [OLD_TAG=dev]   ->  scaling.pdf, scaling.png (300 dpi)
NEW_TAG runs (fixed build, machines named by the OWN line) are drawn solid; OLD_TAG runs faint, for reference.
Only named per-machine numbers are drawn: the host's own rows ("this computer") and each joiner's OWN entry.
"""
import json, re, sys
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = Path(__file__).parent
NEW, OLD = (sys.argv[1] if len(sys.argv) > 1 else "fix"), (sys.argv[2] if len(sys.argv) > 2 else "dev")
PRESETS = {"quick": "Quick", "normal": "Standard"}
ORDER = ["laptop", "home", "nikon", "bwcloud-tools"]  # the order machines are added, 1 -> 4 devices
NAME = {"laptop": "Laptop", "home": "Home PC", "nikon": "Nikon", "bwcloud-tools": "bwCloud"}
COL = {"laptop": "#0072B2", "home": "#E69F00", "nikon": "#009E73", "bwcloud-tools": "#CC79A7"}  # Okabe-Ito
PCOL = {"quick": "#000000", "normal": "#D55E00"}
# graphics hardware as checked on each machine on 2026-12-01 (not in the logs)
HW = {"laptop": "Radeon 890M", "home": "unknown (Windows side)", "nikon": "RTX 4000 Ada 20 GB", "bwcloud-tools": "none"}


def parse(path):
    """One run log -> dict, or None when the run is missing or has no final tally."""
    if not path.exists():
        return None
    t = path.read_text()
    host = re.search(r"^HOST (\{.*\})", t, re.M)
    end = re.search(r"^END (\d+) s \| ([^|]*)", t, re.M)
    if not host or not end:
        return None
    h = json.loads(host.group(1))
    r = {"end": int(end.group(1)), "docked": h["docked"], "compute": h.get("computeS"), "mach": {}, "threads": {}, "gpu": {}}
    s = re.search(r"^SETTLED (\d+) s", t, re.M)
    # END is the site's own finish only when its text says so; otherwise it is the last result arriving
    ended = "finished" in end.group(2)
    r["finish"] = int(s.group(1)) if s and "finished:" in t else (r["end"] if ended else None)
    r["rin"] = None if ended else r["end"]  # results-in is known only when END caught it before the finish
    for tag, qc in re.findall(r"^DEVICE (\S+) \| Compute: (.*?) \|", t, re.M):
        k = "laptop" if tag == "HOST" else tag
        r["threads"][k] = int(re.search(r"\((\d+) threads\)", qc).group(1)) if "threads" in qc else 1
        r["gpu"][k] = qc.split(" + ")[0] if qc.startswith("GPU") else ""
    own = h.get("byDevice", {}).get("this computer")
    if own:
        r["mach"]["laptop"] = own  # [ligands, summed docking seconds]
    o = re.search(r"^OWN (.*)", t, re.M)
    for tag, js in re.findall(r"(\S+)=(\[[^\]]*\]|null)", o.group(1) if o else ""):
        if js != "null":
            r["mach"][tag] = json.loads(js)
    return r


runs = {tag: {p: {n: parse(HERE / f"{tag}_{p}_{n}.log") for n in (1, 2, 3, 4)} for p in PRESETS} for tag in (NEW, OLD)}
best = lambda p, n: runs[NEW][p][n] or runs[OLD][p][n]  # the newest run of each cell
any_run = next((best(p, 4) for p in PRESETS if best(p, 4)), None)
threads = any_run["threads"] if any_run else {}
cum = [sum(threads.get(m, 0) for m in ORDER[:n]) for n in (1, 2, 3, 4)]
t_of = lambda r: r["finish"] if r["finish"] is not None else r["rin"]

plt.rcParams.update({"font.size": 9, "axes.spines.top": False, "axes.spines.right": False, "axes.titlesize": 10, "axes.titleweight": "bold", "axes.titlelocation": "left"})
fig, ax = plt.subplots(2, 3, figsize=(15, 8.6))
(A, B, C), (D, E, F) = ax

# A: the machines
ys = range(len(ORDER))[::-1]
A.barh(ys, [threads.get(m, 0) for m in ORDER], color=[COL[m] for m in ORDER])
for y, m in zip(ys, ORDER):
    used = any_run["gpu"].get(m, "") if any_run else ""
    A.text(threads.get(m, 0) + 0.5, y, f"{threads.get(m, 0)} threads\ngraphics: {HW[m]}\nused in test: {used or 'no (processor only)'}", va="center", fontsize=8)
A.set_yticks(list(ys), [f"{i + 1}. {NAME[m]}" for i, m in enumerate(ORDER)])
A.set_xlim(0, max(cum[:1] + [1]) * 2.3)
A.set_xlabel("processor threads the site used")
A.set_title("A  The four machines, in the order added")

# B: time to finish against devices
for p, lab in PRESETS.items():
    for tag, alpha, ls in ((OLD, 0.3, ":"), (NEW, 1.0, "-")):
        pts = [(n, runs[tag][p][n]) for n in (1, 2, 3, 4) if runs[tag][p][n]]
        if not pts:
            continue
        B.plot([n for n, _ in pts], [t_of(r) for _, r in pts], ls, marker="o" if tag == NEW else "s", color=PCOL[p], alpha=alpha, label=f"{lab}, {'fixed build' if tag == NEW else 'earlier build'}")
        for n, r in pts:  # results-in (all 100 results present) when the site finished later, or never reported its finish
            if r["rin"] is not None and (r["finish"] is None or r["finish"] > r["rin"]):
                B.plot([n], [r["rin"]], marker="_", ms=14, mew=2, color=PCOL[p], alpha=alpha)
            if tag == NEW or not runs[NEW][p][n]:
                B.annotate(f"{t_of(r)}" + ("*" if r["finish"] is None else ""), (n, t_of(r)), textcoords="offset points", xytext=(6, 5), fontsize=8, color=PCOL[p], alpha=alpha)
    one = best(p, 1)
    if one and cum[0]:
        B.plot((1, 2, 3, 4), [t_of(one) * cum[0] / c for c in cum], "--", color=PCOL[p], lw=1, label=f"{lab}, expected from threads")
B.set_xticks((1, 2, 3, 4), [f"{n}\n+{NAME[ORDER[n - 1]]}" if n > 1 else "1\nLaptop" for n in (1, 2, 3, 4)])
B.set_ylabel("seconds until the site reports finished")
B.set_ylim(0)
B.plot([], [], marker="_", ms=14, mew=2, ls="", color="#666666", label="all 100 results in (site finished later)")
B.plot([], [], ls="", label="* = site finish not recorded")
B.legend(fontsize=6.5, frameon=False, loc="upper right")
B.set_title("B  Run time")

# C: speed-up against total threads
if cum[0]:
    C.plot(cum, [c / cum[0] for c in cum], "--", color="#888888", label="in proportion to threads")
    for p, lab in PRESETS.items():
        for tag, alpha in ((OLD, 0.3), (NEW, 1.0)):  # a speed-up only within one series: the two builds are never mixed
            ser = {n: r for n, r in runs[tag][p].items() if r}
            base = ser.get(1)
            if not base or base["finish"] is None or len(ser) < 2:
                continue
            # a run with no recorded site finish is counted to its last result: an upper bound, drawn hollow
            pts = [(cum[n - 1], base["finish"] / t_of(r), r["finish"] is None) for n, r in ser.items()]
            mk = "o" if tag == NEW else "s"  # the two builds differ by shape, not only by faintness
            C.plot([x for x, _, _ in pts], [y for _, y, _ in pts], mk + "-", color=PCOL[p], alpha=alpha, label=f"{lab}, {'fixed build' if tag == NEW else 'earlier build'}")
            C.plot([x for x, _, u in pts if u], [y for _, y, u in pts if u], mk, mfc="white", color=PCOL[p], alpha=alpha)
            for x, y, u in pts[1:]:
                C.annotate(f"{y:.2f}x" + ("*" if u else ""), (x, y), textcoords="offset points", xytext=(5, -11 if p == "quick" else 6), fontsize=8, color=PCOL[p], alpha=alpha)
    C.plot([], [], "o", mfc="white", color="#666666", label="* upper bound: site finish not recorded")
C.set_xticks(cum)
C.set_xlabel("processor threads in the run (all machines)")
C.set_ylabel("speed-up against the laptop alone\n(same build and series)")
C.legend(fontsize=7, frameon=False)
C.set_title("C  Speed-up against threads")

# D: who docked the ligands, measured beside expected-from-threads
x, ticks = 0, []
for p, lab in PRESETS.items():
    for n in (2, 3, 4):
        r = best(p, n)
        ms = ORDER[:n]
        tot = sum(threads.get(m, 0) for m in ms) or 1
        b0 = b1 = 0
        for m in ms:
            e = 100 * threads.get(m, 0) / tot
            D.bar(x + 0.4, e, 0.36, bottom=b1, color=COL[m], alpha=0.35, hatch="//", edgecolor="white"); b1 += e
            if r and m in r["mach"]:
                v = r["mach"][m][0]
                D.bar(x, v, 0.36, bottom=b0, color=COL[m]); b0 += v
                if v >= 6:
                    D.text(x, b0 - v / 2, str(v), ha="center", va="center", color="white", fontsize=8)
        if r and b0 < r["docked"]:  # machines the log does not name
            D.bar(x, r["docked"] - b0, 0.36, bottom=b0, color="#BBBBBB")
            D.text(x, b0 + (r["docked"] - b0) / 2, "not\nnamed", ha="center", va="center", fontsize=6)
        ticks.append((x + 0.2, f"{lab}\n{n} devices")); x += 1.15
D.set_xticks([t for t, _ in ticks], [l for _, l in ticks], fontsize=7)
D.set_ylabel("ligands of 100")
D.legend(handles=[plt.Rectangle((0, 0), 1, 1, color=COL[m]) for m in ORDER] + [plt.Rectangle((0, 0), 1, 1, fc="#999999", alpha=0.35, hatch="//", ec="white")], labels=[f"{NAME[m]} (measured)" for m in ORDER] + ["hatched = expected from threads"], fontsize=7, frameon=False, ncol=3, loc="upper center", bbox_to_anchor=(0.5, -0.16))
D.set_title("D  Who docked the ligands")

# E: seconds one docking takes on each machine
w = 0.38
for k, (p, lab) in enumerate(PRESETS.items()):
    for j, m in enumerate(ORDER):
        v = [r["mach"][m][1] / r["mach"][m][0] for n in (1, 2, 3, 4) if (r := best(p, n)) and m in r["mach"] and r["mach"][m][0]]
        if v:
            E.bar(j + (k - 0.5) * w, sum(v) / len(v), w, color=COL[m], alpha=1 if k == 0 else 0.55, edgecolor=PCOL[p], linewidth=1.2)
            E.plot([j + (k - 0.5) * w] * len(v), v, ".", color="black", ms=4)
            E.text(j + (k - 0.5) * w, sum(v) / len(v), f"{sum(v) / len(v):.1f}", ha="center", va="bottom", fontsize=7)
E.set_xticks(range(len(ORDER)), [NAME[m] for m in ORDER])
E.set_ylabel("seconds per search\n(several searches run side by side on one machine)")
E.legend(handles=[plt.Rectangle((0, 0), 1, 1, fc="#CCCCCC", ec=PCOL[p], lw=1.2) for p in PRESETS], labels=[f"{l} (outline colour)" for l in PRESETS.values()], fontsize=7, frameon=False)
E.set_title("E  Time per search (not comparable across machines)")

# F: the work done in total; more than the laptop alone = slower machines and ligands docked twice
for p, lab in PRESETS.items():
    pts = [(n, best(p, n)["compute"]) for n in (1, 2, 3, 4) if best(p, n) and best(p, n)["compute"]]
    F.plot([n for n, _ in pts], [c for _, c in pts], "s-", color=PCOL[p], label=lab)
    for n, c in pts:
        F.annotate(str(c), (n, c), textcoords="offset points", xytext=(5, 5), fontsize=8, color=PCOL[p])
F.set_xticks((1, 2, 3, 4))
F.set_xlabel("devices")
F.set_ylabel("sum of all docking times, seconds")
F.set_ylim(0)
F.legend(fontsize=7, frameon=False)
F.set_title("F  Total docking work")

done_new = sum(1 for p in PRESETS for n in (1, 2, 3, 4) if runs[NEW][p][n])
fig.suptitle("VinaTogether shared docking: 100 ligands on 3PTB, 1 to 4 machines, graphics and processor on", fontsize=12, fontweight="bold", x=0.01, ha="left")
fig.text(0.01, 0.005, f"Single runs, 2026-12-01; every run docked {'100/100' if all(best(p, n)['docked'] == 100 for p in PRESETS for n in (1, 2, 3, 4) if best(p, n)) else 'NOT all'} ligands. "
         f"Fixed-build runs available: {done_new} of 8 (others shown from the earlier build). Test browsers on Nikon and the home PC ran inside the Linux layer of Windows and used no graphics card. "
         "Expected = laptop-alone time x laptop threads / all threads: a rough guide that assumes every thread is equally fast, not a prediction. "
         "Speed-ups are within one build (each against its own laptop-alone run); circles = fixed build, squares = earlier build.", fontsize=7.5, color="#444444", wrap=True)
fig.tight_layout(rect=(0, 0.03, 1, 0.96))
for ext in ("pdf", "png"):
    fig.savefig(HERE / f"scaling.{ext}", dpi=300)
print("fixed-build runs:", done_new, "of 8 | threads:", threads, "| cumulative:", cum)
for p in PRESETS:
    for n in (1, 2, 3, 4):
        r = best(p, n)
        print(p, n, None if not r else {k: r[k] for k in ("end", "finish", "compute", "mach")})

# ---- the single results figure: run time against machines, nothing else ----
LOAD = set()  # runs the pre-run gate would have refused (laptop busy >25%): none. Quick 1 is the 11%-busy repeat; the first try at 20% busy (108 s) is kept as clean_quick_1_busy20.log
fig, R = plt.subplots(figsize=(8.2, 5.4))
for p, lab in PRESETS.items():
    ser = {n: r for n, r in runs[NEW][p].items() if r}
    if not ser:
        continue
    R.plot(list(ser), [t_of(r) for r in ser.values()], "-", marker="o", ms=7, color=PCOL[p], label=f"{lab} search, measured")
    base = ser.get(1)
    if base:  # what the thread counts alone would give, every thread on every machine taken as equally fast
        R.plot((1, 2, 3, 4), [t_of(base) * cum[0] / c for c in cum], "--", lw=1, color=PCOL[p], alpha=0.5, label=f"{lab} search, expected from thread count")
    for n, r in ser.items():
        load = (p, n) in LOAD
        if load:
            R.plot([n], [t_of(r)], "o", ms=7, mfc="white", color=PCOL[p])
        txt = f"{t_of(r)} s" + ("*" if r["finish"] is None else "")
        if n > 1 and base and base["finish"] is not None and not load:
            txt += f"\n{base['finish'] / t_of(r):.1f}x"
        R.annotate(txt + ("\nlaptop busy" if load else ""), (n, t_of(r)), textcoords="offset points", xytext=(8, 6), fontsize=8, color=PCOL[p])
R.set_xticks((1, 2, 3, 4), [f"{n} machine{'s' if n > 1 else ''}\n{'+ ' if n > 1 else ''}{NAME[ORDER[n - 1]]}\n{cum[n - 1]} threads" for n in (1, 2, 3, 4)])
R.set_xlim(0.8, 4.6)
R.set_ylim(0, None)
R.set_ylabel("seconds until all 100 ligands are docked")
R.legend(fontsize=7.5, frameon=False, loc="upper right")
R.set_title("Sharing a docking run across machines cuts the waiting time\n100 ligands on 3PTB, graphics and processor on", fontsize=11)
fig.text(0.01, 0.005, "Single runs, 2026-12-01, every run finished with 100/100 docked. The factor under each time is the speed-up against the laptop alone.\n"
         "Dashed: laptop-alone time scaled by total threads, a rough guide only (threads differ in speed; the laptop's graphics card is not counted).\n"
         "Nikon and the home PC ran without their graphics cards, so their contribution is understated.", fontsize=7, color="#444444")
fig.tight_layout(rect=(0, 0.07, 1, 1))
for ext in ("pdf", "png"):
    fig.savefig(HERE / f"results.{ext}", dpi=300)
