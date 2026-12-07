import json
import statistics
import sys

d = json.load(open(sys.argv[1]))
verbose = len(sys.argv) > 2
rs = d["results"]


def med(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else float("nan")


def p90(xs):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(len(xs) * 0.9))] if xs else float("nan")


print(f"mode={d['mode']} cpu={d['cpu']}x rtt={d['rtt']}ms pick={d['pick']} n={len(rs)}")
paint = [r["paintMs"] for r in rs]
print(f"  tap -> next card painted: median {med(paint):.0f} ms, p90 {p90(paint):.0f}, min {min(paint):.0f}, max {max(paint):.0f}")
print(f"  tap -> 'Pressed' shown:   median {med([r['pressedMs'] for r in rs]):.0f} ms")


def stage(r, path, method=None):
    for x in r["resources"]:
        if x["path"].endswith(path):
            return x
    return None


for label, suffix in [("POST act", "/act"), ("GET /home", "/home"), ("GET fragment", "/fragment")]:
    starts = [stage(r, suffix)["start"] for r in rs if stage(r, suffix)]
    ends = [stage(r, suffix)["end"] for r in rs if stage(r, suffix)]
    if starts:
        print(f"  page {label:13s} start {med(starts):5.0f}  end {med(ends):5.0f}  dur {med([e - s for s, e in zip(starts, ends)]):5.0f}")
calls = {}
for r in rs:
    for c in r["axiCalls"]:
        calls.setdefault(c["call"], []).append(c["ms"])
for name, xs in calls.items():
    print(f"  axi {name:10s} n={len(xs):3d} median {med(xs):5.0f} ms  p90 {p90(xs):5.0f}")
counts = [len(r["axiCalls"]) for r in rs]
print(f"  axi calls per press: median {med(counts)}")
others = [r.get("other") for r in rs if r.get("other")]
if others:
    print(f"  other status lines: {others[:3]}")
if verbose:
    for r in rs:
        print(r["trial"], round(r["paintMs"]), [(x["path"].split("/")[-1], round(x["start"]), round(x["end"])) for x in r["resources"]])
        print("   ", [(c["call"], round(c["start"]), round(c["ms"])) for c in r["axiCalls"]])
