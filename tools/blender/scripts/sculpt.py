"""Coarse scripted sculpt: subdivision plus a displace texture and/or smooth (object-mode modifiers).

Sculpt-mode operators (mesh_filter, dyntopo) crash Blender 5.3 in --background on Windows
(EXCEPTION_ACCESS_VIOLATION in the undo stack). These modifiers are coarser than hand sculpting
but they run reliably without a window.
"""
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


def displace(obj, strength, size):
    tex = bpy.data.textures.new("SculptNoise", "CLOUDS")
    if hasattr(tex, "noise_scale"):
        tex.noise_scale = max(0.05, float(size))
    mod = obj.modifiers.new("SculptDisplace", "DISPLACE")
    mod.texture = tex
    mod.strength = strength
    select_only([obj])
    bpy.ops.object.modifier_apply(modifier=mod.name)


def main(job):
    options = opts(job)
    obj = load_glb(job.get("input"))
    before = triangle_count(obj)
    stand_on_floor(obj)
    select_only([obj])
    mode = (options.get("mode") or "inflate").lower()
    strength = float(options.get("strength") or 0.25)
    iterations = int(options.get("iterations") or 2)
    levels = int(options.get("levels") or 2)

    sub = obj.modifiers.new("SculptSubsurf", "SUBSURF")
    sub.levels = max(1, levels)
    sub.render_levels = max(1, levels)
    bpy.ops.object.modifier_apply(modifier=sub.name)

    if mode != "smooth":
        sign = -0.5 if mode == "flatten" else 1.0
        displace(obj, strength * sign, float(options.get("noise_scale") or 0.4))

    if mode in {"smooth", "flatten", "relax"} or options.get("smooth", mode == "smooth"):
        mod = obj.modifiers.new("SculptSmooth", "SMOOTH")
        if hasattr(mod, "iterations"):
            mod.iterations = max(2, iterations)
        if hasattr(mod, "factor"):
            mod.factor = float(options.get("smooth_factor") or 0.5)
        select_only([obj])
        bpy.ops.object.modifier_apply(modifier=mod.name)

    shade_auto_smooth(obj)
    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(
        job,
        {
            "script": "sculpt",
            "method": "modifiers",
            "mode": mode,
            "trianglesBefore": before,
            "note": "Scripted sculpt uses subdivision, displace and smooth modifiers. Sculpt-mode brushes crash Blender in the background, so this is coarser than sculpting by hand.",
        },
        obj,
    )


if __name__ == "__main__":
    run(main)
