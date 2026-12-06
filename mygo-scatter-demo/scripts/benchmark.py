"""Real-window benchmark over MyGo's documented, local automation protocol.

Measures input + idle round trips and native MYGO_FRAME_STATS separately.
No sampling, no headless renderer, no per-point elements, no forced GC.
"""
import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import socket
import statistics
import subprocess
import time


def summary(values):
    if not values:
        return None
    ordered = sorted(values)
    return {"n": len(values), "p50_ms": round(statistics.median(values), 3),
            "p95_ms": round(ordered[math.ceil(len(values) * .95) - 1], 3),
            "max_ms": round(max(values), 3), "mean_ms": round(statistics.mean(values), 3)}


class Client:
    def __init__(self, path, process):
        self.serial = 0
        self.window = None
        deadline = time.monotonic() + 40
        while True:
            self.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            try:
                self.socket.connect(path)
                break
            except OSError:
                self.socket.close()
                if process.poll() is not None:
                    raise RuntimeError(f"demo exited with code {process.returncode}")
                if time.monotonic() > deadline:
                    raise TimeoutError("demo automation socket did not open")
                time.sleep(.05)
        self.socket.settimeout(20)
        self.reader = self.socket.makefile("rb")
        deadline = time.monotonic() + 30
        while True:
            windows = self.call("windows")["windows"]
            if windows:
                self.window = windows[0]["id"]
                break
            if time.monotonic() > deadline:
                raise TimeoutError("no native window opened")
            time.sleep(.05)
        self.idle()

    def call(self, method, params=None):
        self.serial += 1
        p = dict(params or {})
        if self.window is not None and method != "windows":
            p["window"] = self.window
        self.socket.sendall((json.dumps({"id": self.serial, "method": method, "params": p}) + "\n").encode())
        result = json.loads(self.reader.readline())
        if "error" in result:
            raise RuntimeError(f"{method}: {result['error']}")
        return result.get("result", {})

    def idle(self):
        return self.call("idle", {"timeout": 15000})

    def events(self, *events):
        self.call("input", {"events": list(events)})
        self.idle()

    def press(self, key):
        self.call("act", {"key": key, "action": "press"})
        self.idle()

    def capture(self, path):
        result = self.call("capture")
        image = base64.b64decode(result["png"])
        path.write_bytes(image)
        return {"file": path.name, "width": result["width"], "height": result["height"],
                "sha256": hashlib.sha256(image).hexdigest()}


def frames_from(text):
    frames = []
    for line in text.splitlines():
        m = re.search(r"frame (\d+) took ([\d.]+) ms: build ([\d.]+).*?layout ([\d.]+), paint ([\d.]+), present ([\d.]+) \((.*?)\), other", line)
        if m:
            frames.append({"frame": int(m[1]), "total_ms": float(m[2]), "build_ms": float(m[3]),
                           "layout_ms": float(m[4]), "paint_ms": float(m[5]), "present_ms": float(m[6]), "path": m[7]})
    return frames


def run(args, count, repeat):
    tag = f"{count}-r{repeat}"
    log_path = args.output / f"frames-{tag}.log"
    memory_path = args.output / f"memory-{tag}.json"
    # Bind only loopback. Windows Python builds may not expose AF_UNIX.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        address = probe.getsockname()
    env = dict(os.environ, MYGO_AUTOMATION=f"tcp:{address[0]}:{address[1]}", MYGO_FRAME_STATS="all")
    env.pop("MYGO_GPU", None)
    env.pop("MYGO_UNCAPPED", None)
    record = {"points": count, "repeat": repeat, "stages": {}, "screenshots": {}}
    with log_path.open("w", encoding="utf-8") as log:
        process = subprocess.Popen([str(args.exe), "-points", str(count), "-stats-file", str(memory_path), "-benchmark"],
                                   cwd=args.exe.parent.parent, env=env, stdout=log, stderr=log)
        client = None
        try:
            client = Client(address, process)
            record["windows"] = client.call("windows")["windows"]
            tree = client.call("tree")["nodes"]
            plot = next(n for n in tree if n.get("label") == "Scatter plot")["bounds"]
            # Stay near the dense central cluster; add the component's axis margins.
            x = plot["x"] + plot["width"] * .53
            y = plot["y"] + plot["height"] * .58
            client.press("memory")
            record["memory_loaded"] = json.loads(memory_path.read_text())
            if count == 0:
                return record
            # Warm text, Hover and bitmap caches before any measured sample.
            for i in range(12):
                client.events({"type": "pointerMove", "x": x + i, "y": y})

            def stage(name, event):
                client.idle()
                offset = log_path.stat().st_size
                latencies = []
                for i in range(args.samples):
                    start = time.perf_counter_ns()
                    event(i)
                    latencies.append((time.perf_counter_ns() - start) / 1e6)
                client.idle()
                with log_path.open("rb") as reader:
                    reader.seek(offset)
                    frames = frames_from(reader.read().decode("utf-8", "replace"))
                drawn = [f for f in frames if "drawn on the GPU" in f["path"] and "unchanged" not in f["path"]]
                record["stages"][name] = {
                    "input_idle": summary(latencies), "latencies_ms": latencies,
                    "native_gpu_frames": summary([f["total_ms"] for f in drawn]),
                    "native_build": summary([f["build_ms"] for f in drawn]),
                    "native_paint": summary([f["paint_ms"] for f in drawn]),
                    "native_present": summary([f["present_ms"] for f in drawn]),
                    "gpu_frame_count": len(drawn), "all_frame_count": len(frames), "frames": frames}
                minimum = args.samples * (.25 if name == "hover" else .8)
                if name != "noop" and len(drawn) < minimum:
                    raise RuntimeError(f"{tag} {name}: only {len(drawn)} GPU frames; window may be covered or desktop locked")
                print(f"{tag} {name}: RPC p50/p95 {summary(latencies)['p50_ms']}/{summary(latencies)['p95_ms']} ms; GPU frames {len(drawn)}", flush=True)

            stage("noop", lambda i: client.idle())
            stage("hover", lambda i: client.events({"type": "pointerMove", "x": x + 60*math.sin(i*.37), "y": y + 15*math.sin(i*.61)}))
            if repeat == 1:
                record["screenshots"]["hover"] = client.capture(args.output / f"hover-{count}.png")

            client.events({"type": "pointerDown", "button": "middle", "x": x, "y": y})
            stage("pan", lambda i: client.events({"type": "pointerMove", "x": x + 45*math.sin((i+1)*.14), "y": y + 20*math.sin((i+1)*.21)}))
            client.events({"type": "pointerUp", "button": "middle", "x": x, "y": y})
            client.press("fit")
            stage("zoom", lambda i: client.events({"type": "wheel", "precise": True, "x": x, "y": y, "dx": 0, "dy": -8 if i%24 < 12 else 8}))
            client.press("memory")
            record["memory_after_interaction"] = json.loads(memory_path.read_text())
            # Verify view changes after measured stages. Capture overhead is excluded.
            if repeat == 1:
                client.press("fit")
                client.events({"type": "pointerMove", "x": 5, "y": 5})
                before = client.capture(args.output / f"fit-{count}.png")
                client.events({"type": "pointerDown", "button": "middle", "x": x, "y": y})
                client.events({"type": "pointerMove", "x": x+80, "y": y+35})
                client.events({"type": "pointerUp", "button": "middle", "x": x+80, "y": y+35})
                pan = client.capture(args.output / f"pan-{count}.png")
                client.events({"type": "wheel", "precise": True, "x": x, "y": y, "dx": 0, "dy": -120})
                zoom = client.capture(args.output / f"zoom-{count}.png")
                record["screenshots"].update(fit=before, pan=pan, zoom=zoom)
                record["view_changed"] = {"pan": before["sha256"] != pan["sha256"], "zoom": pan["sha256"] != zoom["sha256"]}
                assert all(record["view_changed"].values())
            return record
        finally:
            if client:
                client.reader.close()
                client.socket.close()
            # Stop only the child process created by this run.
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", type=Path, default=Path("bin/scatter-demo.exe"))
    parser.add_argument("--output", type=Path, default=Path("results/windows"))
    parser.add_argument("--samples", type=int, default=80)
    parser.add_argument("--rounds", type=int, default=2)
    parser.add_argument("--counts", type=int, nargs="+", default=[0, 100_000, 1_000_000])
    args = parser.parse_args()
    args.exe = args.exe.resolve()
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    data = {"environment": {"platform": platform.platform(), "processor": platform.processor(),
                            "logical_cpus": os.cpu_count(), "mygo": "v0.11.1", "scatter": "v0.4.0",
                            "date": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "samples": args.samples,
                            "notes": "Native visible window; stock scatter; input+idle includes IPC and frame pacing; not mouse-to-photon; GPU VRAM not separately measured."}, "runs": []}
    try:
        for count in args.counts:
            for repeat in range(1, (1 if count == 0 else args.rounds) + 1):
                result = run(args, count, repeat)
                data["runs"].append(result)
                (args.output / "results.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    finally:
        (args.output / "results.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {args.output / 'results.json'}", flush=True)


if __name__ == "__main__":
    main()
