"""Smart-UV unwrap a mesh, then export + preview."""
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


import math


def main(job):
    options = opts(job)
    obj = load_glb(job.get("input"))
    stand_on_floor(obj)
    select_only([obj])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    method = (options.get("method") or "smart").lower()
    margin = float(options.get("margin") or 0.02)
    if method == "unwrap":
        bpy.ops.uv.unwrap(margin=margin)
    elif method == "cube":
        bpy.ops.uv.cube_project()
    else:
        try:
            bpy.ops.uv.smart_project(angle_limit=math.radians(float(options.get("angle") or 66)), island_margin=margin)
        except TypeError:
            bpy.ops.uv.smart_project(island_margin=margin)
    bpy.ops.object.mode_set(mode="OBJECT")
    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(job, {"script": "uv_unwrap", "method": method}, obj)


if __name__ == "__main__":
    run(main)
