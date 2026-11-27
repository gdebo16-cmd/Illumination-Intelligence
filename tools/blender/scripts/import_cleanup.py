"""Import a .glb (Eclipse figure or any other), clean it up, export and preview."""
from __future__ import annotations

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _kit import (  # noqa: E402
    export_glb,
    finish,
    frame_object,
    load_glb,
    merge_by_distance,
    render_preview,
    run,
    select_only,
    shade_auto_smooth,
    stand_on_floor,
    triangle_count,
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
    options = opts(job)
    obj = load_glb(job.get("input"))
    before = triangle_count(obj)
    stand_on_floor(obj)
    weld = float(options.get("weld", 0.0001))
    if weld > 0:
        merge_by_distance(obj, weld)
    if options.get("smooth"):
        shade_auto_smooth(obj, angle=float(options.get("smooth_angle", 30)))
    if options.get("decimate"):
        ratio = max(0.05, min(1.0, float(options["decimate"])))
        if ratio < 1:
            mod = obj.modifiers.new("CleanupDecimate", "DECIMATE")
            mod.ratio = ratio
            select_only([obj])
            bpy.ops.object.modifier_apply(modifier=mod.name)
    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(job, {"script": "import_cleanup", "trianglesBefore": before}, obj)


if __name__ == "__main__":
    run(main)
