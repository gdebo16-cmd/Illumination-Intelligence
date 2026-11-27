"""Create a simple beveled primitive, export a .glb and a preview PNG."""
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


SHAPES = ("cube", "uv_sphere", "ico_sphere", "cylinder", "cone", "torus", "plane", "monkey")


def add_shape(kind, size):
    kind = (kind or "cube").lower()
    if kind not in SHAPES:
        raise RuntimeError(f"Unknown shape {kind}. Use one of: {', '.join(SHAPES)}")
    loc = (0, 0, 0)
    if kind == "cube":
        bpy.ops.mesh.primitive_cube_add(size=size, location=loc)
    elif kind == "uv_sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(radius=size / 2, segments=32, ring_count=16, location=loc)
    elif kind == "ico_sphere":
        bpy.ops.mesh.primitive_ico_sphere_add(radius=size / 2, subdivisions=2, location=loc)
    elif kind == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(radius=size / 2, depth=size, location=loc)
    elif kind == "cone":
        bpy.ops.mesh.primitive_cone_add(radius1=size / 2, depth=size, location=loc)
    elif kind == "torus":
        bpy.ops.mesh.primitive_torus_add(major_radius=size / 2, minor_radius=size / 6, location=loc)
    elif kind == "plane":
        bpy.ops.mesh.primitive_plane_add(size=size, location=loc)
    else:
        bpy.ops.mesh.primitive_monkey_add(size=size, location=loc)
    return bpy.context.view_layer.objects.active


def main(job):
    from _kit import clear_scene

    options = opts(job)
    clear_scene()
    size = float(options.get("size") or 1.0)
    obj = add_shape(options.get("shape") or "cube", size)
    obj.name = options.get("name") or "Primitive"
    bevel = float(options.get("bevel") or 0.04)
    segments = int(options.get("bevel_segments") or 3)
    if bevel > 0 and (options.get("shape") or "cube") != "plane":
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel * size
        mod.segments = max(1, segments)
        mod.limit_method = "ANGLE"
        select_only([obj])
        bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    stand_on_floor(obj)
    shade_auto_smooth(obj)
    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(job, {"script": "new_primitive", "shape": options.get("shape") or "cube"}, obj)


if __name__ == "__main__":
    run(main)
