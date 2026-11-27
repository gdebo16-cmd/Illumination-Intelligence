# Umbra Blender tools

Headless Blender scripts for Flickers (and for you to run by hand).

## Pipeline

1. **Prism** paints a picture (`make_image`).
2. **Eclipse** turns that picture into a `.glb` with TRELLIS.2 (`make_figure`, then `get_figure` until it is done).
3. **Blender** (these scripts) imports that `.glb` to clean up, sculpt, paint, unwrap, bake, and re-export, plus a preview PNG.

Flickers call this through the `eclipse` tool group (`make_figure`, `get_figure`, `edit_figure`, `blender_run`). Outputs land in `apps/suite/data/umbra/blender/` unless `save_as_figure` writes a new Eclipse figure.

## Run a script by hand

```
blender.exe --background --factory-startup --python-exit-code 1 --python tools/blender/scripts/import_cleanup.py -- job.json
```

`job.json` looks like:

```json
{
  "input": "C:/path/to/figure.glb",
  "output": "C:/path/to/result.glb",
  "preview": "C:/path/to/preview.png",
  "result": "C:/path/to/result.json",
  "options": {}
}
```

Previews render with **Cycles on the CPU** (no GPU). Scripted sculpt uses object-mode modifiers (subdivision, displace, smooth). Sculpt-mode brushes crash Blender in the background, so this is coarser than sculpting by hand.

## Scripts

| Script | What it does |
| --- | --- |
| `import_cleanup` | Import an Eclipse (or any) `.glb`, join it, stand it on the floor, weld loose vertices, optional smooth, export + preview. |
| `new_primitive` | Make a beveled cube, sphere, etc., export + preview. |
| `mesh_edit` | Bevel, boolean, decimate, or smooth an existing mesh. |
| `sculpt` | Subdivision plus a displace texture and/or smooth (object-mode modifiers). Sculpt-mode brushes crash Blender in the background. |
| `paint` | Vertex-colour or a flat texture fill / tint. |
| `uv_unwrap` | Smart UV unwrap. |
| `bake_normals` | Bake a normal map from a higher-detail copy onto the mesh and hook it up. |
| `export_glb` | Re-export a `.glb` (after other edits) and render a preview. |
| `render_preview` | Render a preview PNG only (Cycles CPU). |
