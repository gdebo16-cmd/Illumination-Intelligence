#!/usr/bin/env python3
"""Run each library script once, headless, and collect previews + a result .glb.

Usage (from the Illumination repo root, on the Raider):
    py -3 tools/blender/verify_scripts.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

REPO = Path.cwd()
SCRIPTS = REPO / "tools" / "blender" / "scripts"
OUT = REPO / "apps" / "suite" / "data" / "umbra" / "blender" / "_verify"
ECLIPSE = REPO / "apps" / "suite" / "data" / "eclipse"
BLENDER = Path(r"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe")
TIMEOUT = 15 * 60


def find_blender() -> Path:
    env = os.environ.get("BLENDER_PATH")
    if env and Path(env).is_file():
        return Path(env)
    if BLENDER.is_file():
        return BLENDER
    root = Path(r"C:\Program Files\Blender Foundation")
    if root.is_dir():
        versions = sorted(root.glob("Blender */blender.exe"), reverse=True)
        if versions:
            return versions[0]
    raise SystemExit("Blender not found. Install it or set BLENDER_PATH.")


def smallest_eclipse_glb() -> Path | None:
    if not ECLIPSE.is_dir():
        return None
    glbs = sorted(ECLIPSE.glob("*.glb"), key=lambda p: p.stat().st_size)
    return glbs[0] if glbs else None


def run_script(blender: Path, name: str, job: dict) -> dict:
    script = SCRIPTS / f"{name}.py"
    if not script.is_file():
        raise FileNotFoundError(script)
    job_path = Path(job["result"]).with_name(f"{name}.job.json")
    job_path.parent.mkdir(parents=True, exist_ok=True)
    job_path.write_text(json.dumps(job), encoding="utf-8")
    result_path = Path(job["result"])
    if result_path.exists():
        result_path.unlink()
    cmd = [
        str(blender),
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        "--python",
        str(script),
        "--",
        str(job_path),
    ]
    started = time.time()
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT)
    seconds = round(time.time() - started, 1)
    answer = None
    if result_path.is_file():
        try:
            answer = json.loads(result_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            answer = None
    log_tail = ((proc.stderr or "") + "\n" + (proc.stdout or "")).strip().splitlines()[-20:]
    ok = bool(answer and answer.get("ok")) and proc.returncode == 0
    return {
        "script": name,
        "ok": ok,
        "seconds": seconds,
        "returncode": proc.returncode,
        "answer": answer,
        "log_tail": log_tail,
        "files": (answer or {}).get("files") if isinstance(answer, dict) else [],
    }


def job_for(name: str, input_path: str | None, stem: str) -> dict:
    folder = OUT / stem
    folder.mkdir(parents=True, exist_ok=True)
    payload = {
        "output": str(folder / "result.glb"),
        "preview": str(folder / "preview.png"),
        "result": str(folder / "result.json"),
        "options": {"preview_size": 512, "samples": 12, "engine": "CYCLES"},
    }
    if input_path:
        payload["input"] = input_path
    return payload


def main() -> int:
    blender = find_blender()
    OUT.mkdir(parents=True, exist_ok=True)
    print(f"Blender: {blender}")
    print(f"Output:  {OUT}")
    results = []

    # 1. new primitive (beveled cube) — this is also the input for most other scripts
    primitive = job_for("new_primitive", None, "01-new_primitive")
    primitive["options"].update({"shape": "cube", "size": 1.0, "bevel": 0.08, "bevel_segments": 3})
    results.append(run_script(blender, "new_primitive", primitive))
    print(("OK " if results[-1]["ok"] else "FAIL"), "new_primitive", results[-1]["seconds"], "s")
    cube = primitive["output"] if results[-1]["ok"] else None

    chain = [
        ("mesh_edit", {"bevel": 0.03, "bevel_segments": 2, "smooth": True}),
        ("sculpt", {"mode": "inflate", "strength": 0.2, "iterations": 1, "detail": "multires", "levels": 1}),
        ("paint", {"mode": "texture", "color": "#2a6fbf"}),
        ("uv_unwrap", {"method": "smart"}),
        ("bake_normals", {"size": 512, "levels": 1, "strength": 0.02, "bake_samples": 4}),
        ("export_glb", {"smooth": True}),
        ("render_preview", {}),
    ]
    source = cube
    n = 2
    for name, options in chain:
        if not source:
            results.append({"script": name, "ok": False, "seconds": 0, "error": "no input (previous step failed)"})
            print("SKIP", name)
            n += 1
            continue
        payload = job_for(name, source, f"{n:02d}-{name}")
        payload["options"].update(options)
        results.append(run_script(blender, name, payload))
        print(("OK " if results[-1]["ok"] else "FAIL"), name, results[-1]["seconds"], "s")
        if results[-1]["ok"] and name != "render_preview" and Path(payload["output"]).is_file():
            source = payload["output"]
        n += 1

    eclipse = smallest_eclipse_glb()
    if eclipse:
        payload = job_for("import_cleanup", str(eclipse), "09-import_cleanup")
        payload["options"].update({"weld": 0.0001, "smooth": True})
        results.append(run_script(blender, "import_cleanup", payload))
        print(("OK " if results[-1]["ok"] else "FAIL"), "import_cleanup", results[-1]["seconds"], "s", "input=", eclipse.name)
    else:
        results.append({"script": "import_cleanup", "ok": False, "seconds": 0, "error": "no Eclipse .glb found"})
        print("SKIP import_cleanup (no Eclipse .glb)")

    summary = {
        "blender": str(blender),
        "ok": sum(1 for r in results if r.get("ok")),
        "failed": [r["script"] for r in results if not r.get("ok")],
        "results": results,
    }
    (OUT / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"\n{summary['ok']}/{len(results)} scripts ok. Failed: {summary['failed'] or 'none'}")
    print(f"Summary: {OUT / 'summary.json'}")
    return 0 if not summary["failed"] else 1


if __name__ == "__main__":
    sys.exit(main())
