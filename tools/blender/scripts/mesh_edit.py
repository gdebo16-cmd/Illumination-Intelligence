"""Bevel, boolean, decimate or smooth an existing mesh, then export + preview."""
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
    select_only([obj])

    bevel = float(options.get("bevel") or 0)
    if bevel > 0:
        mod = obj.modifiers.new("EditBevel", "BEVEL")
        mod.width = bevel
        mod.segments = int(options.get("bevel_segments") or 3)
        mod.limit_method = "ANGLE"
        bpy.ops.object.modifier_apply(modifier=mod.name)

    boolean = (options.get("boolean") or "").upper()
    if boolean in {"DIFFERENCE", "UNION", "INTERSECT"}:
        lo, hi = __import__("_kit", fromlist=["world_bounds"]).world_bounds(obj)
        size = max((hi - lo).length * 0.35, 0.05)
        offset = float(options.get("boolean_offset") or 0.15)
        bpy.ops.mesh.primitive_cube_add(size=size, location=(offset, 0, (lo.z + hi.z) / 2))
        cutter = bpy.context.view_layer.objects.active
        cutter.name = "Cutter"
        select_only([obj])
        mod = obj.modifiers.new("EditBoolean", "BOOLEAN")
        mod.operation = boolean
        mod.operand_type = "OBJECT"
        mod.object = cutter
        try:
            mod.solver = "EXACT"
        except Exception:
            pass
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)
        select_only([obj])

    ratio = options.get("decimate")
    if ratio is not None and float(ratio) < 1:
        mod = obj.modifiers.new("EditDecimate", "DECIMATE")
        mod.ratio = max(0.05, min(1.0, float(ratio)))
        bpy.ops.object.modifier_apply(modifier=mod.name)

    if options.get("smooth"):
        iterations = int(options.get("smooth_iterations") or 3)
        mod = obj.modifiers.new("EditSmooth", "SMOOTH")
        if hasattr(mod, "iterations"):
            mod.iterations = iterations
        if hasattr(mod, "factor"):
            mod.factor = float(options.get("smooth_factor") or 0.5)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        shade_auto_smooth(obj)

    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(job, {"script": "mesh_edit", "trianglesBefore": before}, obj)


if __name__ == "__main__":
    run(main)
