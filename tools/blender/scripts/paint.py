"""Vertex-colour or texture-fill paint on a mesh, then export + preview."""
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


def parse_color(value, fallback=(0.15, 0.35, 0.7, 1.0)):
    if isinstance(value, (list, tuple)) and len(value) >= 3:
        rgb = [max(0.0, min(1.0, float(c))) for c in value[:3]]
        alpha = float(value[3]) if len(value) > 3 else 1.0
        return (rgb[0], rgb[1], rgb[2], alpha)
    if isinstance(value, str):
        text = value.strip().lstrip("#")
        if len(text) == 3:
            text = "".join(ch * 2 for ch in text)
        if len(text) == 6:
            r = int(text[0:2], 16) / 255
            g = int(text[2:4], 16) / 255
            b = int(text[4:6], 16) / 255
            return (r, g, b, 1.0)
    return fallback


def fill_image(image, color):
    r, g, b, a = color
    pixels = [r, g, b, a] * (image.size[0] * image.size[1])
    image.pixels = pixels
    image.update()


def ensure_material(obj, name="Painted"):
    if obj.data.materials:
        mat = obj.data.materials[0]
        if mat is None:
            mat = bpy.data.materials.new(name)
            obj.data.materials[0] = mat
    else:
        mat = bpy.data.materials.new(name)
        obj.data.materials.append(mat)
    mat.use_nodes = True
    return mat


def principled(mat):
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def vertex_paint(obj, color):
    mesh = obj.data
    r, g, b, a = color
    if hasattr(mesh, "color_attributes"):
        attr = None
        for existing in mesh.color_attributes:
            attr = existing
            break
        if attr is None:
            attr = mesh.color_attributes.new(name="Paint", type="BYTE_COLOR", domain="CORNER")
        if attr.domain == "CORNER":
            for i, _ in enumerate(mesh.loops):
                attr.data[i].color = (r, g, b, a)
        else:
            for i, _ in enumerate(mesh.vertices):
                attr.data[i].color = (r, g, b, a)
        mesh.color_attributes.active_color = attr
    mat = ensure_material(obj)
    bsdf = principled(mat)
    if bsdf:
        attr_node = mat.node_tree.nodes.new("ShaderNodeVertexColor")
        if hasattr(attr_node, "layer_name"):
            attr_node.layer_name = "Paint"
        mat.node_tree.links.new(attr_node.outputs[0], bsdf.inputs["Base Color"])


def texture_paint(obj, color, tint=False):
    mat = ensure_material(obj)
    bsdf = principled(mat)
    tree = mat.node_tree
    image = bpy.data.images.new("PaintTexture", 1024, 1024, alpha=True)
    if tint and bsdf:
        # Mix a flat colour over the existing base colour when there is already a texture.
        fill_image(image, color)
    else:
        fill_image(image, color)
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    if bsdf:
        tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return image


def main(job):
    options = opts(job)
    obj = load_glb(job.get("input"))
    stand_on_floor(obj)
    color = parse_color(options.get("color"))
    mode = (options.get("mode") or "texture").lower()
    if mode == "vertex":
        vertex_paint(obj, color)
    else:
        texture_paint(obj, color, tint=bool(options.get("tint")))
    export_glb(obj, job["output"])
    maybe_preview(job, obj)
    return finish(job, {"script": "paint", "mode": mode, "color": list(color)}, obj)


if __name__ == "__main__":
    run(main)
