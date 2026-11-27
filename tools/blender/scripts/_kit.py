"""Shared helpers for Umbra's headless Blender scripts (tools/blender/scripts)."""

from __future__ import annotations

import json
import math
import os
import sys
import traceback

import bpy
from mathutils import Vector


def log(*parts):
    print("[blender-kit]", *parts, flush=True)


def load_job():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if not argv:
        raise RuntimeError("Pass a job.json path after --")
    with open(argv[0], encoding="utf-8") as handle:
        return json.load(handle)


def ensure_dir(path):
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)


def select_only(objects, active=None):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = active or (objects[0] if objects else None)


def world_bounds(obj):
    corners = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    lo = Vector((min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners)))
    hi = Vector((max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners)))
    return lo, hi


def triangle_count(obj):
    mesh = obj.data
    mesh.calc_loop_triangles()
    return len(mesh.loop_triangles)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def load_glb(path):
    """Import a .glb and join it into one mesh with transforms applied."""
    if not path or not os.path.isfile(path):
        raise RuntimeError(f"Input .glb not found: {path}")
    clear_scene()
    bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("The file has no mesh in it.")
    select_only(meshes)
    try:
        bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    except Exception:
        pass
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if len(meshes) > 1:
        select_only(meshes)
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.name = "Figure"
    return obj


def stand_on_floor(obj):
    lo, _hi = world_bounds(obj)
    obj.location.z -= lo.z
    bpy.context.view_layer.update()
    bpy.ops.object.origin_set(type="ORIGIN_GEOMETRY", center="BOUNDS")
    lo, _hi = world_bounds(obj)
    obj.location.z -= lo.z
    bpy.context.view_layer.update()


def merge_by_distance(obj, distance=0.0001):
    select_only([obj])
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    try:
        bpy.ops.mesh.remove_doubles(threshold=distance)
    except TypeError:
        bpy.ops.mesh.remove_doubles()
    bpy.ops.object.mode_set(mode="OBJECT")


def shade_auto_smooth(obj, angle=30):
    select_only([obj])
    try:
        bpy.ops.object.shade_auto_smooth(angle=math.radians(angle))
        return
    except Exception:
        pass
    try:
        bpy.ops.object.shade_smooth()
        mesh = obj.data
        if hasattr(mesh, "use_auto_smooth"):
            mesh.use_auto_smooth = True
            mesh.auto_smooth_angle = math.radians(angle)
    except Exception:
        pass


def export_glb(obj, path):
    ensure_dir(path)
    select_only([obj])
    kwargs = dict(filepath=path, export_format="GLB", use_selection=True)
    try:
        bpy.ops.export_scene.gltf(**kwargs, export_apply=True)
    except TypeError:
        bpy.ops.export_scene.gltf(**kwargs)


def frame_object(obj):
    lo, hi = world_bounds(obj)
    center = (lo + hi) / 2
    size = max((hi - lo).length, 0.05)
    cam_data = bpy.data.cameras.new("PreviewCamera")
    cam = bpy.data.objects.new("PreviewCamera", cam_data)
    bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    dist = size * 1.7
    cam.location = center + Vector((dist * 0.7, -dist * 0.95, dist * 0.55))
    direction = center - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    cam_data.clip_end = max(100.0, size * 20)

    key_data = bpy.data.lights.new("Key", "AREA")
    key_data.energy = 250
    key_data.size = size
    key = bpy.data.objects.new("Key", key_data)
    key.location = center + Vector((dist * 0.45, -dist * 0.25, dist * 0.9))
    bpy.context.scene.collection.objects.link(key)

    fill_data = bpy.data.lights.new("Fill", "SUN")
    fill_data.energy = 2.0
    fill = bpy.data.objects.new("Fill", fill_data)
    fill.rotation_euler = (0.6, 0.15, 0.7)
    bpy.context.scene.collection.objects.link(fill)

    rim_data = bpy.data.lights.new("Rim", "AREA")
    rim_data.energy = 80
    rim_data.size = size * 0.6
    rim = bpy.data.objects.new("Rim", rim_data)
    rim.location = center + Vector((-dist * 0.6, dist * 0.4, dist * 0.5))
    bpy.context.scene.collection.objects.link(rim)

    world = bpy.data.worlds.new("PreviewWorld")
    bpy.context.scene.world = world
    world.use_nodes = True
    background = world.node_tree.nodes.get("Background")
    if background:
        background.inputs[0].default_value = (0.16, 0.15, 0.14, 1)
        background.inputs[1].default_value = 0.5


def render_preview(path, engine="CYCLES", size=512, samples=16):
    """Render a PNG. Default is Cycles on the CPU (no GPU). Workbench is a faster option."""
    if not path:
        return None
    ensure_dir(path)
    scene = bpy.context.scene
    wanted = (engine or "CYCLES").upper()
    if wanted == "WORKBENCH":
        scene.render.engine = "BLENDER_WORKBENCH"
        if hasattr(scene, "display"):
            try:
                scene.display.shading.light = "STUDIO"
                scene.display.shading.color_type = "TEXTURE"
            except Exception:
                pass
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = int(samples)
        scene.cycles.use_denoising = False
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = "NONE"
        except Exception:
            pass
    scene.render.filepath = path
    scene.render.image_settings.file_format = "PNG"
    scene.render.resolution_x = int(size)
    scene.render.resolution_y = int(size)
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    bpy.ops.render.render(write_still=True)
    return path


def files_that_exist(*paths):
    return [p for p in paths if p and os.path.isfile(p)]


def finish(job, info, obj=None):
    if obj is not None:
        info.setdefault("triangles", triangle_count(obj))
        lo, hi = world_bounds(obj)
        info.setdefault("size", [round(hi.x - lo.x, 4), round(hi.y - lo.y, 4), round(hi.z - lo.z, 4)])
    info["files"] = files_that_exist(job.get("output"), job.get("preview"))
    info["blender"] = bpy.app.version_string
    info["engine"] = bpy.context.scene.render.engine
    return info


def run(handler):
    result_path = None
    try:
        job = load_job()
        for key in ("input", "output", "preview", "result"):
            if job.get(key):
                job[key] = os.path.abspath(job[key])
        out = job.get("result") or job.get("output") or job.get("preview")
        if not out:
            raise RuntimeError("Job is missing output, preview and result paths.")
        result_path = job.get("result") or (out + ".result.json")
        ensure_dir(result_path)
        info = handler(job)
        with open(result_path, "w", encoding="utf-8") as handle:
            json.dump({"ok": True, **info}, handle)
        log("done", json.dumps(info))
    except Exception as err:
        traceback.print_exc()
        if result_path:
            ensure_dir(result_path)
            with open(result_path, "w", encoding="utf-8") as handle:
                json.dump({"ok": False, "error": f"{type(err).__name__}: {err}"}, handle)
        sys.exit(1)
