#!/usr/bin/env python3
"""Surgical inserts into existing Illumination files. Run from the repo root."""
from pathlib import Path
import sys


def repo() -> Path:
    cwd = Path.cwd()
    if (cwd / "apps" / "suite" / "lib" / "umbra" / "tools.ts").exists():
        return cwd
    raise SystemExit(f"Run from the Illumination repo root, not {cwd}")


def replace_once(path: Path, old: str, new: str, label: str) -> None:
    text = path.read_text(encoding="utf-8")
    if old not in text:
        if new in text or new.strip() in text:
            print(f"skip {label}: already applied")
            return
        raise SystemExit(f"Could not find patch point for {label} in {path}")
    if text.count(old) != 1:
        raise SystemExit(f"Patch point for {label} is not unique in {path} ({text.count(old)} times)")
    path.write_text(text.replace(old, new, 1), encoding="utf-8")
    print(f"patched {label}: {path}")


def main() -> None:
    root = repo()

    blender = root / "apps/suite/lib/eclipse/blender.ts"
    replace_once(
        blender,
        "/** Run one Blender job after any that are already running. */\n"
        "export function runBlender(job: BlenderJob): Promise<BlenderResult> {\n"
        "  const mine = line.then(() => runOnce(job));\n"
        "  line = mine.catch(() => undefined);\n"
        "  return mine;\n"
        "}\n",
        "/** Run a Blender function after any job already in the queue (Eclipse edits and Flicker scripts share this). */\n"
        "export function enqueueBlender<T>(work: () => Promise<T>): Promise<T> {\n"
        "  const mine = line.then(work);\n"
        "  line = mine.catch(() => undefined);\n"
        "  return mine;\n"
        "}\n"
        "\n"
        "/** Run one Blender job after any that are already running. */\n"
        "export function runBlender(job: BlenderJob): Promise<BlenderResult> {\n"
        "  return enqueueBlender(() => runOnce(job));\n"
        "}\n",
        "enqueueBlender",
    )

    figures = root / "apps/suite/lib/eclipse/figures.ts"
    replace_once(
        figures,
        "/** A profile's figures, newest first. */\n"
        "export function listFigures(userId: string, limit = 60): EclipseFigure[] {",
        "/**\n"
        " * Save an already-made .glb as a new edited copy of a finished figure (the original stays).\n"
        " * Used by Flicker blender_run when save_as_figure is set.\n"
        " */\n"
        "export function saveEditedFigureFromGlb(userId: string, sourceId: string, glbPath: string, name?: string): EclipseFigure {\n"
        "  ready();\n"
        "  const source = getFigure(userId, sourceId);\n"
        "  if (!source || source.status !== 'done') throw new Error('That figure isn’t finished yet.');\n"
        "  if (!fs.existsSync(glbPath)) throw new Error('The new .glb was not found.');\n"
        "  const id = crypto.randomUUID();\n"
        "  const createdAt = new Date().toISOString();\n"
        "  if (fs.existsSync(sourcePath(source.id))) fs.copyFileSync(sourcePath(source.id), sourcePath(id));\n"
        "  fs.copyFileSync(glbPath, modelPath(id));\n"
        "  const bytes = fs.statSync(modelPath(id)).size;\n"
        "  const label = (name?.trim() || (source.name.endsWith(' (edited)') ? source.name : `${source.name.slice(0, 71)} (edited)`)).slice(0, 80);\n"
        "  db.prepare(\n"
        "    `INSERT INTO EclipseFigure (id, user_id, name, source_image_id, quality, remove_background, seed, status, createdAt,\n"
        "       mode, source_figure_id, size_bytes, machine)\n"
        "     VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?, 'edit', ?, ?, ?)`,\n"
        "  ).run(\n"
        "    id, userId, label, source.sourceImageId, source.quality, source.removeBackground ? 1 : 0, source.seed, createdAt,\n"
        "    source.id, bytes, 'Blender',\n"
        "  );\n"
        "  return getFigure(userId, id)!;\n"
        "}\n"
        "\n"
        "/** A profile's figures, newest first. */\n"
        "export function listFigures(userId: string, limit = 60): EclipseFigure[] {",
        "saveEditedFigureFromGlb",
    )

    library = root / "apps/suite/lib/creators/library.ts"
    replace_once(
        library,
        "import { params, str, type Capability } from './contract';\n",
        "import { listFigures } from '@/lib/eclipse/figures';\nimport { params, str, type Capability } from './contract';\n",
        "library import",
    )
    replace_once(
        library,
        "    'Look up what the user has in the suite: kind \"images\" (their latest Prism pictures with ids, for edit_image), \"fonts\" (Astra fonts), \"styles\" (art style ids, including their trained LoRA styles), or \"models\" (the Prism painters and what each is good at).',",
        "    'Look up what the user has in the suite: kind \"images\" (their latest Prism pictures with ids, for edit_image), \"figures\" (their Eclipse 3D figures with ids, for get_figure / blender_run), \"fonts\" (Astra fonts), \"styles\" (art style ids, including their trained LoRA styles), or \"models\" (the Prism painters and what each is good at).',",
        "library description",
    )
    replace_once(
        library,
        "      parameters: params({ kind: { type: 'string', enum: ['images', 'fonts', 'styles', 'models'] } }, ['kind']),",
        "      parameters: params({ kind: { type: 'string', enum: ['images', 'figures', 'fonts', 'styles', 'models'] } }, ['kind']),",
        "library enum",
    )
    replace_once(
        library,
        "    } else if (kind === 'models') {\n"
        "      lines = PRISM_MODELS.filter((m) => !('cloud' in m && m.cloud)).map((m) => `${m.id} | ${m.name} | ${m.note}`);\n"
        "    } else throw new Error('kind must be images, fonts, styles or models.');",
        "    } else if (kind === 'figures') {\n"
        "      lines = listFigures(ctx.userId, 20).map((f) => `${f.id} | ${f.status} | ${f.name} | ${f.quality}${f.modelUrl ? ' | .glb ready' : ''}`);\n"
        "    } else if (kind === 'models') {\n"
        "      lines = PRISM_MODELS.filter((m) => !('cloud' in m && m.cloud)).map((m) => `${m.id} | ${m.name} | ${m.note}`);\n"
        "    } else throw new Error('kind must be images, figures, fonts, styles or models.');",
        "library figures branch",
    )

    umbra = root / "apps/suite/config/umbra.ts"
    replace_once(
        umbra,
        "  { id: 'creator', name: 'Creator tools', description: 'Edits your Prism pictures, looks up your pictures, fonts and styles, and has the code model write creative code (Lottie, SVG, shaders) as text. No files or repos.' },\n"
        "  { id: 'notes', name: 'Memory', description: 'Looks up what it already knows about you, and Remembers things about you between chats on its own, and shares what it learns about you with Lumen and your other Flickers.' },",
        "  { id: 'creator', name: 'Creator tools', description: 'Edits your Prism pictures, looks up your pictures, fonts and styles, and has the code model write creative code (Lottie, SVG, shaders) as text. No files or repos.' },\n"
        "  { id: 'eclipse', name: 'Eclipse 3D', description: 'Turns a Prism picture into a 3D figure with Eclipse (TRELLIS.2), then uses Blender (no window) to clean up, sculpt, paint, unwrap, bake and export a .glb, with a preview picture.' },\n"
        "  { id: 'notes', name: 'Memory', description: 'Looks up what it already knows about you, and Remembers things about you between chats on its own, and shares what it learns about you with Lumen and your other Flickers.' },",
        "umbra BOT_TOOLS",
    )

    tools = root / "apps/suite/lib/umbra/tools.ts"
    replace_once(
        tools,
        "import { TUTOR_TOOLS } from './tutor';\nimport type { ToolDef } from './types';",
        "import { TUTOR_TOOLS } from './tutor';\nimport { ECLIPSE_TOOLS } from './eclipse-tools';\nimport type { ToolDef } from './types';",
        "tools import",
    )
    replace_once(
        tools,
        "  creator: CREATOR_TOOLS,\n  notes: [saveNote, recallMemory],",
        "  creator: CREATOR_TOOLS,\n  eclipse: ECLIPSE_TOOLS,\n  notes: [saveNote, recallMemory],",
        "tools registry",
    )

    print("all patches applied")


if __name__ == "__main__":
    main()
