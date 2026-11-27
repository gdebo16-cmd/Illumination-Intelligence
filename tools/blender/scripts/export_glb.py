"""Re-export a mesh as a .glb and render a preview."""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _kit import (  # noqa: E402
    export_glb,
    finish,
    frame_object,
    load_glb,
    render_preview,
    run,
    select_only,
    shade_auto_smooth,
    stand_on_floor,
)

import bpy  # noqa: E402


def opts(job):
    return job.get("options") or {}


def maybe_preview(job, obj):
    preview = job.get("preview")
    if not preview:
        return
    frame_object(obj)
    options = opts(job)
    render_preview(
        preview,
        engine=options.get("engine") or "CYCLES",
        size=int(options.get("preview_size") or 512),
        samples=int(options.get("samples") or 16),
    )


def main(job):
    obj = load_glb(job.get("input"))
    stand_on_floor(obj)
    if (opts(job).get("smooth") is not False):
        shade_auto_smooth(obj)
    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(job, {"script": "export_glb"}, obj)


if __name__ == "__main__":
    run(main)
