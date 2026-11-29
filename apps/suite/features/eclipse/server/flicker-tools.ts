// features/eclipse/server/flicker-tools.ts — Flicker tools for Eclipse figures and headless Blender.
// Eclipse offers them to Flickers through its plugin (features/eclipse/plugin.ts).
//
// Pipeline: Prism paints a picture (make_image) → Eclipse turns it into a .glb with TRELLIS.2
// (make_figure, then get_figure until it is done) → blender_run imports that .glb to clean up,
// sculpt, paint, unwrap, bake and re-export, with a preview PNG.
//
// look_at_figure shows a finished figure from four sides without starting Blender: the picture is
// drawn in the app from the .glb (quick-look.ts), in about a second.
//
// Writes stay in apps/suite/data/umbra/blender/ (or a new Eclipse figure when save_as_figure
// is set). Writing anywhere else, or running a custom Python script, waits for the user's OK
// (the same approval cards as the Coder host tools, asked for through core/creators/approvals.ts).

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { findEclipseQuality, type EclipseQualityId } from '@/features/eclipse/config';
import {
  figureLook,
  getFigure,
  listFigures,
  figureFile,
  saveEditedFigureFromGlb,
  startFigure,
  startEditedFigure,
  type EclipseFigure,
} from '@/features/eclipse/server/figures';
import { madeByFlicker } from '@/core/assets/assets';
import { askFirst, isSecretPath, setApprovalOutcome } from '@/core/creators/approvals';
import type { Capability } from '@/core/creators/contract';
import { pictures } from '@/core/creators/plugin';
import type { ApprovalView, ToolContext, ToolDef, ToolResult } from '@/core/creators/types';
import {
  BLENDER_SCRIPT_NAMES,
  blenderScriptPath,
  isBlenderScriptName,
  runBlenderScript,
  type BlenderScriptName,
} from '@/features/eclipse/server/blender-script';
import { LOOK_VIEWS } from '@/features/eclipse/server/quick-look';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const params = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });

const DATA_ROOT = () => path.join(process.cwd(), 'data', 'umbra', 'blender');
const ECLIPSE_ROOT = () => path.join(process.cwd(), 'data', 'eclipse');
const MAX_IMAGE_SIDE = 2048;
const SCRIPT_HELP = BLENDER_SCRIPT_NAMES.join(', ');

const SCRIPT_NOTES: Record<BlenderScriptName, string> = {
  import_cleanup: 'Import an Eclipse (or other) .glb, join it, stand it on the floor, weld loose vertices, optionally smooth or decimate, export and preview.',
  new_primitive: 'Create a beveled cube, uv_sphere, ico_sphere, cylinder, cone, torus, plane or monkey. No input figure needed.',
  mesh_edit: 'Bevel, boolean (DIFFERENCE/UNION/INTERSECT), decimate and/or smooth an existing mesh.',
  sculpt: 'Coarse scripted sculpt using subdivision, a displace texture and/or smooth (object-mode modifiers). Not as fine as sculpting by hand.',
  paint: 'Fill the mesh with a vertex colour or a flat texture (colour as #RRGGBB or [r,g,b] 0..1).',
  uv_unwrap: 'Smart UV unwrap (or unwrap / cube).',
  bake_normals: 'Bake a tangent normal map from a higher-detail copy and hook it to the material.',
  export_glb: 'Re-export a .glb and render a preview.',
  render_preview: 'Render a preview PNG only (Cycles on the CPU).',
};

// ------------------------------------------------------------------ paths & jobs

function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function jobDir(userId: string, jobId: string) {
  return path.join(DATA_ROOT(), userId, jobId);
}

export interface BlenderJobManifest {
  id: string;
  userId: string;
  script: string;
  createdAt: string;
  files: string[];
  figureId?: string;
  savedFigureId?: string;
}

export function readBlenderJob(userId: string, jobId: string): BlenderJobManifest | null {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const file = path.join(jobDir(userId, jobId), 'manifest.json');
  if (!fs.existsSync(file)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as BlenderJobManifest;
    return manifest.userId === userId ? manifest : null;
  } catch {
    return null;
  }
}

export function readBlenderJobFile(userId: string, jobId: string, kind: 'preview' | 'model'): Buffer | null {
  const manifest = readBlenderJob(userId, jobId);
  if (!manifest) return null;
  const file =
    kind === 'preview'
      ? path.join(jobDir(userId, jobId), 'preview.png')
      : path.join(jobDir(userId, jobId), 'result.glb');
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

function allowedRoots(ctx: ToolContext): string[] {
  const roots = [DATA_ROOT(), ECLIPSE_ROOT(), os.tmpdir()];
  if (ctx.workspaceRoot) roots.push(ctx.workspaceRoot);
  return roots;
}

function isAllowedPath(ctx: ToolContext, target: string): boolean {
  const full = path.resolve(target);
  return allowedRoots(ctx).some((root) => isInside(root, full));
}

function describeFigure(figure: EclipseFigure): string {
  const bits = [
    `id ${figure.id}`,
    `name "${figure.name}"`,
    `status ${figure.status}`,
    `quality ${figure.quality}`,
  ];
  if (figure.mode === 'edit' && figure.sourceFigureId) bits.push(`edited from ${figure.sourceFigureId}`);
  if (figure.sizeBytes) bits.push(`${(figure.sizeBytes / 1e6).toFixed(1)} MB`);
  if (figure.status === 'working') bits.push(`running for ${Math.round(figure.age)}s — call get_figure again shortly`);
  if (figure.status === 'failed') bits.push(`error: ${figure.error ?? 'unknown'}`);
  if (figure.status === 'done') bits.push(`model at ${figure.modelUrl}`);
  return bits.join(' | ');
}

// ------------------------------------------------------------------ make / get / edit figure

const makeFigure: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'make_figure',
      description:
        'Step 2 of Prism → Eclipse → Blender: turn one of the user\'s Prism pictures into a 3D figure with Eclipse (TRELLIS.2). Get the picture id from make_image (a new painting) or list_creations kind "images" (an existing one). Starts the job and returns a figure id straight away; the figure takes minutes. Then call get_figure with that id until status is "done" (do not invent a .glb path). Once it is done, call blender_run with the same figure_id, usually script "import_cleanup" first. Quality: quick, standard (default) or best.',
      parameters: params(
        {
          image_id: { type: 'string', description: 'Prism picture id.' },
          name: { type: 'string', description: 'What to call the figure. Defaults to the picture\'s prompt.' },
          quality: { type: 'string', enum: ['quick', 'standard', 'best'], description: 'Detail vs speed. Default standard.' },
          remove_background: { type: 'boolean', description: 'Cut the subject out first (default true). Set false for a Prism cut-out that already has a clear background.' },
        },
        ['image_id'],
      ),
    },
  },
  label: (a) => `Making a 3D figure${str(a.name) ? ` “${str(a.name).slice(0, 40)}”` : ''}`,
  run: async (a, ctx) => {
    const imageId = str(a.image_id);
    // The picture is Prism's; Eclipse reads it through the suite's picture source (core/creators/plugin.ts).
    const image = imageId ? pictures().get(ctx.userId, imageId) : null;
    const raw = image ? pictures().readFile(ctx.userId, image.id) : null;
    if (!image || !raw) throw new Error('That Prism picture wasn’t found. Use list_creations (kind "images") to get a picture id.');
    const png = await sharp(raw)
      .rotate()
      .resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    const quality = findEclipseQuality(a.quality).id as EclipseQualityId;
    const figure = startFigure(ctx.userId, {
      png,
      name: (str(a.name) || image.prompt || 'Figure').slice(0, 80),
      sourceImageId: image.id,
      quality,
      removeBackground: a.remove_background !== false,
    });
    // A figure is an asset (core/assets). The index notes which Flicker asked for it.
    madeByFlicker(ctx.userId, figure.id, ctx.botId);
    return {
      assets: [figure.id],
      output:
        `Eclipse has started the figure and will keep working in the background. ${describeFigure(figure)}. ` +
        'Call get_figure with this id until status is "done" (or "failed"). Do not invent a .glb path. Once it is done, pass the same figure_id to blender_run (script "import_cleanup") to clean it up.',
      summary: `Started figure ${figure.id} (${quality})`,
    };
  },
};

const getFigureTool: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'get_figure',
      description:
        'Step 3 of Prism → Eclipse → Blender: check one Eclipse figure by id (status, name, .glb readiness). Call this after make_figure or edit_figure until status is "done", then pass that figure_id to blender_run. If you omit figure_id, lists the user\'s latest figures (list_creations kind "figures" also lists them, but cannot start Blender).',
      parameters: params({ figure_id: { type: 'string', description: 'The figure id to check. Omit to list recent figures.' } }, []),
    },
  },
  label: (a) => (str(a.figure_id) ? 'Checking a figure' : 'Listing figures'),
  run: async (a, ctx) => {
    const id = str(a.figure_id);
    if (!id) {
      const list = listFigures(ctx.userId, 20);
      const output = list.length ? list.map(describeFigure).join('\n') : 'No Eclipse figures yet. Use make_figure with a Prism picture id.';
      return { output, summary: `${list.length} figures` };
    }
    const figure = getFigure(ctx.userId, id);
    if (!figure) throw new Error('That figure wasn’t found.');
    return { output: describeFigure(figure), summary: `${figure.status}: ${figure.name}` };
  },
};

const lookAtFigure: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'look_at_figure',
      description:
        'Take a quick look at a finished Eclipse figure without running Blender: shows the user one picture of it from four sides (three-quarter, front, side, back) and tells you what its file holds (how many triangles, its width, height and depth, its texture size). It takes about a second and needs no graphics card, so use it to check a figure after make_figure, edit_figure or a blender_run saved with save_as_figure, and whenever the user asks to see a figure. You are told the numbers, not what the picture shows: ask the user how it looks. For a properly lit render use blender_run with script "render_preview".',
      parameters: params({ figure_id: { type: 'string', description: 'The finished figure to look at.' } }, ['figure_id']),
    },
  },
  label: () => 'Taking a quick look at a figure',
  run: async (a, ctx) => {
    const figure = getFigure(ctx.userId, str(a.figure_id));
    if (!figure) throw new Error('That figure wasn’t found. Use get_figure without an id to list the figures.');
    if (figure.status !== 'done') throw new Error(`That figure isn’t ready yet (status ${figure.status}). Call get_figure until it is done.`);
    const look = await figureLook(ctx.userId, figure.id);
    if (!look) throw new Error('That figure has no .glb on disk.');
    const { triangles, points, parts, size, texture } = look.facts;
    const [width, height, depth] = size.map((n) => n.toFixed(2));
    // Which way is "up" matters most: a figure much wider or deeper than it is tall may be lying down.
    const lying = size[1] < Math.max(size[0], size[2]) * 0.6 ? ' It is much lower than it is wide or deep: if it should be standing, it may be lying down (edit_figure with tip_forward stands it up).' : '';
    return {
      output:
        `A picture of "${figure.name}" from four sides is now showing in the chat (${LOOK_VIEWS.map((v) => v.name).join(', ')}; a flat drawing, not a lit render). ` +
        `The file holds ${triangles.toLocaleString('en-GB')} triangles on ${points.toLocaleString('en-GB')} points${parts > 1 ? ` in ${parts} pieces` : ''}; it is ${width} wide, ${height} tall and ${depth} deep` +
        `${texture ? `, with a ${texture} pixel colour texture` : ', with no colour texture'}.${lying} You cannot see the picture yourself: ask the user whether it looks right.`,
      summary: `${figure.name.slice(0, 40)}: ${Math.round(triangles / 1000)}k triangles`,
      image: { url: `/api/eclipse/figures/${figure.id}/look`, prompt: `“${figure.name}” from four sides` },
    };
  },
};

const editFigure: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'edit_figure',
      description:
        'Optional Blender edit of a finished Eclipse figure: make a copy with built-in turns (turn, tip forward/back, simplify, shrink textures, hue/saturation/brightness). The original is kept. Returns a new figure id that starts as "working"; call get_figure until it is done. For cleanup, sculpt, paint, unwrap, bake, export or a custom script, use blender_run instead.',
      parameters: params(
        {
          figure_id: { type: 'string', description: 'The finished figure to copy and edit.' },
          turn: { type: 'number', description: 'Degrees to spin it around. Default 0.' },
          tip_forward: { type: 'number', description: 'Degrees to tip it forward (+) or back (-). Useful if it came out lying down.' },
          simplify: { type: 'number', description: 'Fraction of triangles to keep, 0.05..1. Default 1 (unchanged).' },
          texture_size: { type: 'number', description: 'Largest texture side: 0 (leave), 512, 1024, 2048 or 4096.' },
          hue: { type: 'number', description: 'Colour wheel turn in degrees, -180..180.' },
          saturation: { type: 'number', description: '0 (grey) .. 2 (twice as vivid). 1 = unchanged.' },
          brightness: { type: 'number', description: '0.3 .. 2. 1 = unchanged.' },
        },
        ['figure_id'],
      ),
    },
  },
  label: (a) => `Editing a figure${str(a.figure_id) ? '' : ''}`,
  run: async (a, ctx) => {
    const id = str(a.figure_id);
    if (!id) throw new Error('Give a figure_id.');
    const figure = startEditedFigure(ctx.userId, id, {
      turn: a.turn,
      tipForward: a.tip_forward,
      simplify: a.simplify,
      textureSize: a.texture_size,
      hue: a.hue,
      saturation: a.saturation,
      brightness: a.brightness,
    });
    madeByFlicker(ctx.userId, figure.id, ctx.botId);
    return {
      assets: [figure.id],
      output: `Started an edited copy. ${describeFigure(figure)}. Call get_figure with this new id until it is done.`,
      summary: `Editing ${figure.id}`,
    };
  },
};

// ------------------------------------------------------------------ blender_run

const blenderRun: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'blender_run',
      description:
        'Step 4 of Prism → Eclipse → Blender: run a headless Blender script on a finished Eclipse figure (or a .glb already in the Blender/Eclipse folders). ' +
        'First make or pick a figure (make_figure or get_figure / list_creations kind "figures"), wait until get_figure says status is "done", then pass that figure_id here. ' +
        `Scripts: ${SCRIPT_HELP}. ` +
        'Typical cleanup after Eclipse: script "import_cleanup" with the figure_id. Then sculpt, paint, uv_unwrap, bake_normals, export_glb or render_preview as needed. ' +
        'new_primitive makes a simple shape with no input. ' +
        'Returns output file paths and shows a preview picture in the chat. ' +
        'Pass save_as_figure true to also save the result as a new Eclipse figure (needs figure_id). ' +
        'Custom Python (script "custom" + python) or writing outside the Blender/Eclipse folders waits for the user\'s OK. ' +
        'Renders use Cycles on the CPU (no GPU). Scripted sculpt is coarse.',
      parameters: params(
        {
          script: {
            type: 'string',
            enum: [...BLENDER_SCRIPT_NAMES, 'custom'],
            description: `Which script. ${Object.entries(SCRIPT_NOTES).map(([k, v]) => `${k}: ${v}`).join(' ')} custom: your python, needs approval.`,
          },
          figure_id: { type: 'string', description: 'A finished Eclipse figure to load as the input .glb.' },
          input: { type: 'string', description: 'Optional path to a .glb already under the Blender or Eclipse data folders (or the workspace). Prefer figure_id.' },
          options: {
            type: 'object',
            description:
              'Script options. import_cleanup: weld, smooth, decimate (0..1). new_primitive: shape, size, bevel. mesh_edit: bevel, bevel_segments, boolean (DIFFERENCE|UNION|INTERSECT), decimate, smooth. sculpt: mode (inflate|smooth|flatten), strength, iterations, levels, noise_scale. paint: mode (texture|vertex), color (#RRGGBB). uv_unwrap: method (smart|unwrap|cube). bake_normals: size, levels, strength. All scripts accept preview_size, samples, engine (CYCLES|WORKBENCH).',
          },
          save_as_figure: { type: 'boolean', description: 'Also save the result as a new Eclipse figure (needs figure_id).' },
          output_path: { type: 'string', description: 'Optional path for the result .glb. Paths outside the Blender/Eclipse folders need approval.' },
          python: { type: 'string', description: 'Only for script "custom": a Blender Python script. It can read job["input"], job["output"], job["preview"] and job["options"] after importing _kit from the scripts folder. Needs the user\'s OK.' },
        },
        ['script'],
      ),
    },
  },
  label: (a) => `Running Blender (${str(a.script) || 'script'})`,
  run: async (a, ctx) => {
    const script = str(a.script);
    if (!script) throw new Error('Pick a script.');
    const isCustom = script === 'custom';
    if (!isCustom && !isBlenderScriptName(script)) {
      throw new Error(`Unknown script "${script}". Use one of: ${SCRIPT_HELP}, or "custom".`);
    }
    if (isCustom && !str(a.python)) throw new Error('script "custom" needs a python string.');

    const jobId = crypto.randomUUID();
    const dir = jobDir(ctx.userId, jobId);
    fs.mkdirSync(dir, { recursive: true });
    const output = path.join(dir, 'result.glb');
    const preview = path.join(dir, 'preview.png');
    const resultFile = path.join(dir, 'result.json');

    let input: string | undefined;
    const figureId = str(a.figure_id);
    if (figureId) {
      const figure = getFigure(ctx.userId, figureId);
      if (!figure) throw new Error('That figure wasn’t found.');
      if (figure.status !== 'done') throw new Error(`That figure isn’t ready yet (status ${figure.status}). Call get_figure until it is done.`);
      const glb = figureFile(figure.id, 'model');
      if (!fs.existsSync(glb)) throw new Error('That figure has no .glb on disk.');
      input = glb;
    } else if (str(a.input)) {
      input = path.resolve(str(a.input));
      if (isSecretPath(input)) throw new Error('That path isn’t available.');
      if (!isAllowedPath(ctx, input)) {
        throw new Error('The input path must be inside the Blender or Eclipse data folders, or the current workspace. Prefer figure_id.');
      }
      if (!fs.existsSync(input)) throw new Error(`Input file not found: ${input}`);
    } else if (script !== 'new_primitive' && !isCustom) {
      throw new Error('Give a figure_id (or an input .glb path) unless you are making a new_primitive.');
    }

    let finalOutput = output;
    const requestedOut = str(a.output_path);
    let approvalView: ApprovalView | undefined;
    const needsPathApproval = !!(requestedOut && !isAllowedPath(ctx, path.resolve(requestedOut)));
    if (requestedOut) {
      finalOutput = path.resolve(requestedOut);
      if (isSecretPath(finalOutput)) throw new Error('That output path isn’t available.');
    }
    if (isCustom || needsPathApproval) {
      const detail = [
        isCustom ? 'Run a custom Blender Python script (headless).' : 'Write a Blender result outside the usual folders.',
        `Script: ${script}`,
        input ? `Input: ${input}` : 'No input file',
        `Output: ${finalOutput}`,
      ];
      if (isCustom) detail.push('Python:', str(a.python).slice(0, 2000));
      const asked = await askFirst(ctx, isCustom ? 'Run a custom Blender script?' : 'Write a Blender file here?', detail, 'the Blender job');
      if ('result' in asked) return asked.result;
      approvalView = asked.view;
      setApprovalOutcome(approvalView.id, 'running', 'Blender is working…');
    }

    let scriptPath: string;
    if (isCustom) {
      scriptPath = path.join(dir, 'custom.py');
      fs.writeFileSync(scriptPath, str(a.python), 'utf8');
    } else {
      scriptPath = blenderScriptPath(script);
    }

    const options = a.options && typeof a.options === 'object' && !Array.isArray(a.options) ? (a.options as Record<string, unknown>) : {};
    const minutes = script === 'bake_normals' ? 15 : 10;
    ctx.progress?.({ summary: `Blender: ${script}…` });

    try {
      const ran = await runBlenderScript(
        scriptPath,
        { input, output: finalOutput, preview, result: resultFile, options },
        minutes,
      );
      if (approvalView) setApprovalOutcome(approvalView.id, 'done', 'Blender finished');

      let savedFigureId: string | undefined;
      if (a.save_as_figure && figureId && fs.existsSync(finalOutput)) {
        try {
          const saved = saveEditedFigureFromGlb(ctx.userId, figureId, finalOutput);
          savedFigureId = saved.id;
          madeByFlicker(ctx.userId, saved.id, ctx.botId);
        } catch (err) {
          // The Blender files still succeeded; mention the save failure in the output.
          savedFigureId = undefined;
          ran.info.saveAsFigureError = (err as Error).message;
        }
      }

      const manifest: BlenderJobManifest = {
        id: jobId,
        userId: ctx.userId,
        script,
        createdAt: new Date().toISOString(),
        files: ran.files,
        figureId: figureId || undefined,
        savedFigureId,
      };
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

      const previewReady = fs.existsSync(preview);
      const lines = [
        `Blender finished script "${script}".`,
        ran.files.length ? `Files: ${ran.files.join(', ')}` : 'No output files were found.',
        savedFigureId ? `Also saved as Eclipse figure ${savedFigureId}. Call get_figure with that id.` : '',
        previewReady ? 'A preview picture is shown in the chat.' : 'No preview picture was produced.',
        typeof ran.info.note === 'string' ? ran.info.note : '',
        `Job id: ${jobId}.`,
      ].filter(Boolean);
      return {
        output: lines.join(' '),
        summary: `Blender ${script} done`,
        image: previewReady ? { url: `/api/umbra/blender/${jobId}/preview`, prompt: `${script} preview` } : undefined,
        approval: approvalView,
      };
    } catch (err) {
      if (approvalView) setApprovalOutcome(approvalView.id, 'failed', (err as Error).message);
      throw err;
    }
  },
};

/** The five tools as capabilities (core/creators/contract.ts), switched on by the "eclipse" tool id. */
export const ECLIPSE_CAPABILITIES: Capability[] = [makeFigure, getFigureTool, lookAtFigure, editFigure, blenderRun].map((tool) => ({
  app: 'eclipse',
  toolName: tool.schema.function.name,
  group: 'eclipse',
  description: tool.schema.function.description,
  parameters: tool.schema.function.parameters,
  label: tool.label,
  run: tool.run,
}));
