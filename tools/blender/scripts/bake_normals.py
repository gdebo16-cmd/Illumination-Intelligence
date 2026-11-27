"""Bake a normal map from a higher-detail copy onto the mesh, hook it to the material, export + preview."""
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


def ensure_material(obj):
    if obj.data.materials and obj.data.materials[0]:
        mat = obj.data.materials[0]
    else:
        mat = bpy.data.materials.new("Baked")
        obj.data.materials.append(mat)
    mat.use_nodes = True
    return mat


def principled(mat):
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def main(job):
    options = opts(job)
    low = load_glb(job.get("input"))
    stand_on_floor(low)
    size = int(options.get("size") or 1024)
    before = len(low.data.polygons)

    # High copy: remesh or subdivide so there is real detail to bake.
    select_only([low])
    bpy.ops.object.duplicate()
    high = bpy.context.view_layer.objects.active
    high.name = "High"
    levels = int(options.get("levels") or 2)
    mod = high.modifiers.new("HighSubsurf", "SUBSURF")
    mod.levels = max(1, levels)
    mod.render_levels = max(1, levels)
    bpy.ops.object.modifier_apply(modifier=mod.name)
    if options.get("displace", True):
        tex = bpy.data.textures.new("BakeNoise", "CLOUDS")
        if hasattr(tex, "noise_scale"):
            tex.noise_scale = float(options.get("noise_scale") or 0.35)
        disp = high.modifiers.new("HighDisplace", "DISPLACE")
        disp.texture = tex
        disp.strength = float(options.get("strength") or 0.03)
        select_only([high])
        bpy.ops.object.modifier_apply(modifier=disp.name)

    mat = ensure_material(low)
    tree = mat.node_tree
    image = bpy.data.images.new("NormalMap", size, size, alpha=False, float_buffer=False)
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    try:
        image.colorspace_settings.name = "Non-Color"
    except Exception:
        pass
    # The bake target is the selected image node.
    tree.nodes.active = tex

    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = int(options.get("bake_samples") or 8)
    scene.cycles.use_denoising = False
    try:
        bpy.context.preferences.addons["cycles"].preferences.compute_device_type = "NONE"
    except Exception:
        pass
    scene.render.bake.normal_space = "TANGENT"
    scene.render.bake.use_selected_to_active = True
    scene.render.bake.cage_extrusion = float(options.get("cage") or 0.05)
    scene.render.bake.margin = 8

    bpy.ops.object.select_all(action="DESELECT")
    high.select_set(True)
    low.select_set(True)
    bpy.context.view_layer.objects.active = low
    try:
        bpy.ops.object.bake(type="NORMAL")
    except TypeError:
        bpy.ops.object.bake(type="NORMALS")

    bsdf = principled(mat)
    if bsdf:
        normal = tree.nodes.new("ShaderNodeNormalMap")
        tree.links.new(tex.outputs["Color"], normal.inputs["Color"])
        tree.links.new(normal.outputs["Normal"], bsdf.inputs["Normal"])

    map_path = options.get("map") or (os.path.splitext(job["output"])[0] + "_normal.png")
    image.filepath_raw = map_path
    image.file_format = "PNG"
    ensure = os.path.dirname(map_path)
    if ensure:
        os.makedirs(ensure, exist_ok=True)
    image.save()

    bpy.data.objects.remove(high, do_unlink=True)
    shade_auto_smooth(low)
    export_glb(low, job["output"])
    maybe_preview(job, low)
    info = finish(job, {"script": "bake_normals", "map": map_path, "polygonsBefore": before}, low)
    if os.path.isfile(map_path):
        info["files"] = list(dict.fromkeys([*info.get("files", []), map_path]))
    return info


if __name__ == "__main__":
    run(main)
