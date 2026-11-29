# Eclipse: pictures into 3D figures

Eclipse turns one picture into a 3D figure: a `.glb` file that holds the shape and its painted textures. You can spin it in the app, open it in AR on an iPhone, or download it for Blender, a game engine or a 3D printer's slicer.

It runs on **ComfyUI**, the same as Prism, using Microsoft's **TRELLIS.2** model (ComfyUI supports it natively since version 0.34). Jobs wait their turn in the shared GPU queue (`apps/suite/core/queue/queue.ts`), so a figure never fights a Lumen chat or a Prism picture for the graphics card.

## Model files to download

Put these in the `ComfyUI\models` folder on each machine that should make figures. ComfyUI's own TRELLIS.2 template lists the same files.

| File | Folder | Size | Link |
| --- | --- | --- | --- |
| `trellis_2_int8_convrot.safetensors` | `models\diffusion_models` | 4.9 GB | [download](https://huggingface.co/Comfy-Org/TRELLIS.2/resolve/main/diffusion_models/trellis_2_int8_convrot.safetensors) |
| `trellis_2_shape_vae_bf16.safetensors` | `models\vae` | 1.0 GB | [download](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_shape_vae_bf16.safetensors) |
| `trellis_2_texture_vae_bf16.safetensors` | `models\vae` | 0.9 GB | [download](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/vae/trellis_2_texture_vae_bf16.safetensors) |
| `dino_v3_L_naf_fp32.safetensors` | `models\clip_vision` | 1.1 GB | [download](https://huggingface.co/Comfy-Org/Pixal3D/resolve/main/clip_vision/dino_v3_L_naf_fp32.safetensors) |
| `birefnet.safetensors` | `models\background_removal` | 0.4 GB | already there (Prism's Remove background) |

The template also offers **Pixal3D** and **MoGe**. Eclipse doesn't use them, so you can skip those files.

After copying files in, restart ComfyUI (or press "Refresh" in its page). The app notices new files within about a minute.

## How it works

- `apps/suite/features/eclipse/server/figure-workflow.json`: the recipe. It is ComfyUI's "Pixal3D / TRELLIS.2 image to model" template, set to TRELLIS.2, converted by ComfyUI itself into the format the app sends, with the Pixal3D half and the preview boxes removed. It ends in one Save GLB box (`400`).
- `apps/suite/features/eclipse/server/figure.ts`: fills in the recipe (your picture, quality, background switch, seed), sends it to ComfyUI and picks up the `.glb`.
- `apps/suite/features/eclipse/server/figures.ts`: the `EclipseFigure` table and the files in `apps/suite/data/eclipse/` (`<id>.glb` and `<id>-source.png`). Figures are made in the background like Prism pictures, so leaving the app doesn't stop them.
- `apps/suite/app/api/eclipse/figures/`: start a figure (POST), list them (GET), delete one, and serve its `.glb` and its source picture.
- `apps/suite/features/eclipse/components/`: the page. The 3D viewer is Google's `<model-viewer>`; its single file (three.js built in) is kept in `apps/suite/public/vendor/`.
- `apps/suite/features/eclipse/config.ts`: the Quick / Standard / Best qualities (texture size and triangle count).

## Edit and Download as… (Blender)

Under a finished figure there are two more panels. Both use **Blender** on the PC, running without its window. Eclipse finds it in `C:\Program Files\Blender Foundation\Blender X.Y\` (the newest one), or wherever `BLENDER_PATH` in `apps/suite/.env` points.

- **Edit:** turn it, stand it up (tip forward or back), use less detail, use smaller textures, and change the colour, vividness and brightness. Saving makes a **new** figure marked "Edited"; the original stays as it is.
- **Download as…:**
  - **STL for 3D printing:** scaled to the height you choose in millimetres, with an optional round stand, rebuilt as one closed solid (no colours).
  - **USDZ:** Apple's format. Once made, the viewer also uses it for AR on iPhone.
  - **FBX:** for Unity, Unreal and animation programs.
  - **OBJ (zip):** works almost everywhere; the shape, its material file and its pictures.

Exports are saved in `apps/suite/data/eclipse/exports/`, so asking for the same one again is instant.

Code: `apps/suite/features/eclipse/server/blender.ts` starts Blender; `apps/suite/features/eclipse/server/blender/figure_tools.py` is the Blender script (it says what each option does); `apps/suite/features/eclipse/server/exports.ts` keeps track of exports; `apps/suite/features/eclipse/components/FigureTools.tsx` is the panel.

## Tips

- Use one subject with the whole body in view, facing the camera, on a plain background. Prism's cut-outs work well. Eclipse turns off "Remove the background first" for them, since there's nothing left to remove.
- Start with **Quick** to see whether a picture works, then make it again in **Best**.
- The first figure after starting ComfyUI is slow while the models load (several GB).
- If a figure fails with "ran out of memory", close other programs or use Quick. Best bakes 4K textures, which needs the most memory.
