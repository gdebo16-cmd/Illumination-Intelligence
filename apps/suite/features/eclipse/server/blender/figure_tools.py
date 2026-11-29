"""
Eclipse's Blender helper (features/eclipse/server/blender/figure_tools.py).

The app runs Blender without its window (features/eclipse/server/blender.ts):
    blender.exe --background --factory-startup --python figure_tools.py -- job.json

job.json says what to do:
    {
      "input":  "C:/.../<figure>.glb",
      "output": "C:/.../result.<ext>",
      "task":   "edit" | "glb" | "stl" | "obj" | "fbx" | "usdz",
      "options": { ... }        # see EDIT and PRINT below
    }
and this script writes "<output>.result.json" with what happened (or the error).

Every task first loads the figure, joins it into one object, and stands it in the middle of the
floor, so the results line up the same way in every program.

EDIT options (task "edit" makes a new .glb; the other tasks apply them first too):
    turn         degrees to turn it around (spin), e.g. 90
    tipForward   degrees to tip it forward/back (fixes a figure lying down), e.g. 90
    simplify     0..1, how many triangles to keep (0.5 = half). 1 = leave as is
    textureSize  largest texture side in pixels (e.g. 1024); 0 = leave as is
    hue          -180..180 degrees around the colour wheel
    saturation   0..2 (1 = unchanged, 0 = grey)
    brightness   0..2 (1 = unchanged)

PRINT options (task "stl"):
    heightMm     how tall the print is, in millimetres (default 100)
    base         true = add a round stand under the feet
    solid        true = rebuild it as one closed, solid shape (slicers need that)
"""

import json
import math
import os
import shutil
import sys
import traceback
import zipfile

import bpy
import numpy as np
from mathutils import Vector


# --- small helpers ------------------------------------------------------------------------------

def log(*parts):
    print("[eclipse]", *parts, flush=True)


def select_only(objects, active=None):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active or (objects[0] if objects else None)


def world_bounds(obj):
    """Lowest and highest corner of the object, in world space."""
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    lo = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    hi = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    return lo, hi


def triangle_count(obj):
    mesh = obj.data
    mesh.calc_loop_triangles()
    return len(mesh.loop_triangles)


# --- loading ------------------------------------------------------------------------------------

def load_figure(path):
    """Import the .glb and turn it into ONE mesh object with its transforms applied."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("The figure has no shape in it.")

    # glTF files often wrap the shape in empty "nodes"; keep the shape where it is and drop them.
    select_only(meshes)
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH":
            bpy.data.objects.remove(o, do_unlink=True)

    if len(meshes) > 1:
        select_only(meshes)
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    select_only([obj])
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return obj


def stand_on_floor(obj):
    """Centre it over the middle of the floor, with its lowest point touching the floor."""
    lo, hi = world_bounds(obj)
    centre = (lo + hi) / 2
    obj.location -= Vector((centre.x, centre.y, lo.z))
    select_only([obj])
    bpy.ops.object.transform_apply(location=True, rotation=False, scale=False)


# --- edits --------------------------------------------------------------------------------------

def apply_turns(obj, opts):
    turn = float(opts.get("turn", 0) or 0)
    tip = float(opts.get("tipForward", 0) or 0)
    if not turn and not tip:
        return
    # Blender's "up" is Z. Tip forward = around X; turn = around Z (after tipping).
    # Objects loaded from .glb use quaternion rotation, which ignores rotation_euler; switch first.
    obj.rotation_mode = "XYZ"
    obj.rotation_euler = (math.radians(tip), 0.0, math.radians(turn))
    select_only([obj])
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)


def apply_simplify(obj, ratio):
    if ratio >= 0.999:
        return
    ratio = max(0.02, ratio)
    mod = obj.modifiers.new("Simplify", "DECIMATE")
    mod.ratio = ratio
    select_only([obj])
    bpy.ops.object.modifier_apply(modifier=mod.name)


def base_colour_images(obj):
    """The images that colour the figure (Base Color of each material)."""
    found = []
    for slot in obj.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type != "BSDF_PRINCIPLED":
                continue
            socket = node.inputs.get("Base Color")
            for link in socket.links if socket else []:
                src = link.from_node
                # Sometimes a mix/colour node sits in between; walk back to the image.
                for _ in range(4):
                    if src.type == "TEX_IMAGE":
                        break
                    ins = [l.from_node for i in src.inputs for l in i.links]
                    if not ins:
                        break
                    src = ins[0]
                if src.type == "TEX_IMAGE" and src.image and src.image not in found:
                    found.append(src.image)
    return found


def all_images(obj):
    images = []
    for slot in obj.material_slots:
        mat = slot.material
        if mat and mat.use_nodes:
            for node in mat.node_tree.nodes:
                if node.type == "TEX_IMAGE" and node.image and node.image not in images:
                    images.append(node.image)
    return images


def rgb_to_hsv(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = np.max(rgb, axis=-1)
    mn = np.min(rgb, axis=-1)
    diff = mx - mn
    h = np.zeros_like(mx)
    safe = diff > 1e-6
    rc = np.where(safe, (mx - r) / np.where(safe, diff, 1), 0)
    gc = np.where(safe, (mx - g) / np.where(safe, diff, 1), 0)
    bc = np.where(safe, (mx - b) / np.where(safe, diff, 1), 0)
    h = np.where(r == mx, bc - gc, h)
    h = np.where(g == mx, 2.0 + rc - bc, h)
    h = np.where(b == mx, 4.0 + gc - rc, h)
    h = np.where(safe, (h / 6.0) % 1.0, 0.0)
    s = np.where(mx > 1e-6, diff / np.where(mx > 1e-6, mx, 1), 0.0)
    return np.stack([h, s, mx], axis=-1)


def hsv_to_rgb(hsv):
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    i = np.floor(h * 6.0)
    f = h * 6.0 - i
    p = v * (1.0 - s)
    q = v * (1.0 - s * f)
    t = v * (1.0 - s * (1.0 - f))
    i = i.astype(int) % 6
    conds = [i == k for k in range(6)]
    r = np.select(conds, [v, q, p, p, t, v])
    g = np.select(conds, [t, v, v, q, p, p])
    b = np.select(conds, [p, p, t, v, v, q])
    return np.stack([r, g, b], axis=-1)


def save_image_as_png(img, folder):
    """Write an edited image to a real PNG file so every exporter picks up the change."""
    path = os.path.join(folder, f"{bpy.path.clean_name(img.name)}.png")
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    if img.packed_file:
        img.unpack(method="REMOVE")
    img.filepath = path
    img.reload()


def apply_colours(obj, opts, work):
    hue = float(opts.get("hue", 0) or 0)
    sat = float(opts.get("saturation", 1) if opts.get("saturation") is not None else 1)
    bright = float(opts.get("brightness", 1) if opts.get("brightness") is not None else 1)
    if abs(hue) < 0.5 and abs(sat - 1) < 0.01 and abs(bright - 1) < 0.01:
        return 0
    images = base_colour_images(obj)
    for img in images:
        w, h = img.size
        px = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        px = px.reshape(-1, 4)
        hsv = rgb_to_hsv(np.clip(px[:, :3], 0, 1))
        hsv[:, 0] = (hsv[:, 0] + hue / 360.0) % 1.0
        hsv[:, 1] = np.clip(hsv[:, 1] * sat, 0, 1)
        hsv[:, 2] = np.clip(hsv[:, 2] * bright, 0, 1)
        px[:, :3] = hsv_to_rgb(hsv)
        img.pixels.foreach_set(px.ravel())
        img.update()
        save_image_as_png(img, work)
    return len(images)


def shrink_textures(obj, largest, work):
    if not largest:
        return 0
    changed = 0
    for img in all_images(obj):
        w, h = img.size
        if max(w, h) <= largest:
            continue
        k = largest / max(w, h)
        img.scale(max(1, int(w * k)), max(1, int(h * k)))
        save_image_as_png(img, work)
        changed += 1
    return changed


def apply_edits(obj, opts, work):
    apply_turns(obj, opts)
    apply_simplify(obj, float(opts.get("simplify", 1) or 1))
    coloured = apply_colours(obj, opts, work)
    shrunk = shrink_textures(obj, int(opts.get("textureSize", 0) or 0), work)
    stand_on_floor(obj)
    return {"recoloured": coloured, "shrunk": shrunk}


# --- 3D printing --------------------------------------------------------------------------------

def prepare_for_print(obj, opts):
    """Scale to the height asked for (in mm), add a stand, and make it one closed solid."""
    height = float(opts.get("heightMm", 100) or 100)
    height = min(max(height, 10), 1000)
    lo, hi = world_bounds(obj)
    current = max(hi.z - lo.z, 1e-6)
    k = height / current
    obj.scale = (k, k, k)
    select_only([obj])
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    stand_on_floor(obj)

    # Colours don't print on an ordinary printer; drop the materials so the file is just the shape.
    obj.data.materials.clear()

    parts = [obj]
    if opts.get("base", True):
        lo, hi = world_bounds(obj)
        radius = max(hi.x - lo.x, hi.y - lo.y) / 2 * 1.1
        thickness = max(2.0, height * 0.04)
        bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=radius, depth=thickness, location=(0, 0, -thickness / 2 + 0.6))
        parts.append(bpy.context.view_layer.objects.active)
        select_only(parts, active=obj)
        bpy.ops.object.join()
        obj = bpy.context.view_layer.objects.active

    if opts.get("solid", True):
        # Voxel remesh: wraps the figure (and stand) in one closed skin, with no holes or
        # overlapping parts. Detail is about 1/250 of the height (0.4 mm at 10 cm tall).
        mod = obj.modifiers.new("Solid", "REMESH")
        mod.mode = "VOXEL"
        mod.voxel_size = max(height / 250.0, 0.2)
        mod.use_smooth_shade = True
        select_only([obj])
        bpy.ops.object.modifier_apply(modifier=mod.name)
        # Remeshing makes a lot of tiny triangles; keep the file a sensible size.
        tris = triangle_count(obj)
        if tris > 600_000:
            apply_simplify(obj, 600_000 / tris)

    stand_on_floor(obj)
    return obj


# --- exporting ----------------------------------------------------------------------------------

def write_out_textures(obj, work):
    """Pictures from a .glb live packed inside Blender; OBJ and FBX need them as real files."""
    for img in all_images(obj):
        if img.packed_file or not img.filepath or not os.path.exists(bpy.path.abspath(img.filepath)):
            save_image_as_png(img, work)


def export(obj, task, out, work):
    select_only([obj])
    if task in ("obj", "fbx"):
        write_out_textures(obj, work)
    if task in ("edit", "glb"):
        bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", use_selection=True)
    elif task == "stl":
        bpy.ops.wm.stl_export(filepath=out, export_selected_objects=True, ascii_format=False, apply_modifiers=True)
    elif task == "fbx":
        bpy.ops.export_scene.fbx(filepath=out, use_selection=True, path_mode="COPY", embed_textures=True)
    elif task == "usdz":
        # The texture setting changed name in Blender 4.2/5 (export_textures -> export_textures_mode);
        # ask this Blender which one it has.
        names = {p.identifier for p in bpy.ops.wm.usd_export.get_rna_type().properties}
        extra = {}
        if "export_textures_mode" in names:
            extra["export_textures_mode"] = "NEW"
        elif "export_textures" in names:
            extra["export_textures"] = True
        if "export_materials" in names:
            extra["export_materials"] = True
        bpy.ops.wm.usd_export(filepath=out, selected_objects_only=True, **extra)
    elif task == "obj":
        # OBJ keeps its colours in separate files (.mtl and the pictures), so they go in one .zip.
        folder = os.path.join(work, "obj")
        os.makedirs(folder, exist_ok=True)
        base = os.path.basename(out).split(".")[0] or "figure"
        bpy.ops.wm.obj_export(
            filepath=os.path.join(folder, base + ".obj"),
            export_selected_objects=True,
            export_materials=True,
            path_mode="COPY",
        )
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
            for name in sorted(os.listdir(folder)):
                z.write(os.path.join(folder, name), name)
    else:
        raise RuntimeError(f"Unknown task: {task}")


# --- main ---------------------------------------------------------------------------------------

def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if not argv:
        raise RuntimeError("No job file given.")
    job = json.load(open(argv[0], encoding="utf-8"))
    task = job["task"]
    out = job["output"]
    opts = job.get("options") or {}
    work = os.path.join(os.path.dirname(out), "blender-work-" + os.path.basename(out))
    shutil.rmtree(work, ignore_errors=True)  # start clean, so no old files sneak into a .zip
    os.makedirs(work)

    obj = load_figure(job["input"])
    stand_on_floor(obj)
    info = {"trianglesBefore": triangle_count(obj)}
    info.update(apply_edits(obj, opts, work))
    if task == "stl":
        obj = prepare_for_print(obj, opts)
    export(obj, task, out, work)
    lo, hi = world_bounds(obj)
    info.update({
        "trianglesAfter": triangle_count(obj),
        "size": [round(hi.x - lo.x, 3), round(hi.y - lo.y, 3), round(hi.z - lo.z, 3)],
        "bytes": os.path.getsize(out),
        "blender": bpy.app.version_string,
    })
    # The edited textures are already inside the exported file; the work folder isn't needed now.
    # (A .glb or .fbx may still point at them until Blender quits, so ignore errors.)
    shutil.rmtree(work, ignore_errors=True)
    return info


if __name__ == "__main__":
    result_path = None
    try:
        argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
        result_path = json.load(open(argv[0], encoding="utf-8"))["output"] + ".result.json"
        info = main()
        json.dump({"ok": True, **info}, open(result_path, "w", encoding="utf-8"))
        log("done", json.dumps(info))
    except Exception as err:  # report it to the app instead of just crashing
        traceback.print_exc()
        if result_path:
            json.dump({"ok": False, "error": f"{type(err).__name__}: {err}"}, open(result_path, "w", encoding="utf-8"))
        sys.exit(1)
