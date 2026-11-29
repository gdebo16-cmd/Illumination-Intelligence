// core/creators/plugin.ts - the plugin contract (Project Twilight, Phase B).
//
// The rule of the suite: an app (a folder in features/) imports from core/ and from itself, never
// from another app. When one app needs something another app has, it asks core, and core hands
// it whatever the owning app plugged in. A plugin is how an app plugs things in:
//
//   - each app describes what it offers in features/<app>/plugin.ts (a Plugin, below);
//   - features/plugins.ts lists them all. It is the ONE file that may import every app;
//   - instrumentation.ts registers that list when the server starts;
//   - anything that needs what another app offers asks this file (toolGroup, shelves, pictures…);
//   - what each app has made is gathered into one index, core/assets/assets.ts, from each plugin's `assets`.
//
// To let Flickers use a new app: write its plugin.ts, add it to features/plugins.ts. Nothing in
// core or in Umbra changes.

import type { AssetLinkRecord, AssetRecord, AssetType } from '@/core/assets/assets';
import { asTool, type Capability } from './contract';
import type { ApprovalKind, ApprovalView, ToolContext, ToolDef } from './types';

/** One kind of thing a person has made that a Flicker can look up with list_creations. */
export interface LibraryShelf {
  /** What the model passes as `kind`, e.g. "images". */
  kind: string;
  /** What the model reads about it, e.g. 'Prism picture ids, for edit_image or make_figure'. */
  help: string;
  /** One line per thing, e.g. "id | name | status". */
  list: (ctx: Pick<ToolContext, 'userId'>) => string[] | Promise<string[]>;
}

/** The app that keeps the person's pictures (Prism). Other apps read a picture through this. */
export interface PictureSource {
  /** A picture's id and the words it was made from, or null when this person has no picture with that id. */
  get: (userId: string, pictureId: string) => { id: string; prompt: string } | null;
  /** The picture file, or null when this person has no picture with that id. */
  readFile: (userId: string, pictureId: string) => Buffer | null;
}

/** The app that can stop and ask the person for an OK (Umbra's Approve / Deny cards). */
export interface ApprovalDesk {
  request: (ctx: ToolContext, kind: Exclude<ApprovalKind, 'restart_prod'>, title: string, detail: string[]) => ApprovalView;
  current: (id: string) => ApprovalView | null;
  setOutcome: (id: string, outcome: NonNullable<ApprovalView['outcome']>, progress: string) => ApprovalView | null;
}

/** An asset as a file. */
export interface AssetFiles {
  /** The original, read from disk only when asked for. Null while it does not exist yet (still being made). */
  original: () => { data: Buffer; contentType: string; fileName: string } | null;
  /** An address the browser can show as a picture of it, when there is one. */
  previewUrl: string | null;
}

/** Everything one app offers the rest of the suite. Every part is optional. */
export interface Plugin {
  /** The app's folder name in features/, e.g. "prism". It is the plugin's id. */
  app: string;
  /** The name people see, e.g. "Prism". */
  name?: string;
  /** The kinds of asset it can start from: Eclipse accepts an image. */
  accepts?: AssetType[];
  /**
   * Each thing it can do (make, edit, upscale…). One capability serves the creator's own page, a
   * Flicker and, later, the canvas. A capability with a `group` reaches Flickers as a tool under
   * that tool id.
   */
  capabilities?: Capability[];
  /** How one of its assets was made (prompt, seed, model, settings), so it can be reopened or varied. Null if it has no such asset. */
  recipe?: (userId: string, assetId: string) => Record<string, unknown> | null;
  /** One of its assets as a file: the original, and where a browser can load it or a small preview of it. Null if it has no such asset. */
  files?: (userId: string, assetId: string) => AssetFiles | null;
  /** The kinds of asset it makes (core/assets/assets.ts), e.g. ['image', 'video']. */
  makes?: AssetType[];
  /**
   * Everything this person has in this creator right now, and what each thing was made from. The
   * asset index is kept in step with these reports (syncAssets in core/assets/assets.ts), so a creator
   * never writes to the index itself: it only has to answer this truthfully.
   */
  assets?: (userId: string) => { assets: AssetRecord[]; links: AssetLinkRecord[] };
  /**
   * Give one of its assets a new name (what the Library and list_creations show). How it was made
   * (the prompt, the settings) is not touched. False when it has no such asset. Reached through
   * renameAsset in core/assets/assets.ts.
   */
  rename?: (userId: string, assetId: string, title: string) => boolean;
  /**
   * Delete one of its assets for good, with its files. 'working' when it is still being made and
   * so cannot be deleted yet. Reached through deleteAsset in core/assets/assets.ts; a Flicker's
   * tool asks the person first.
   */
  remove?: (userId: string, assetId: string) => 'deleted' | 'working' | 'missing';
  /**
   * Anything else that goes when this asset is deleted, in words for the person who is asked
   * ("The video with this sound on it is deleted too."). Null when only the asset itself goes.
   */
  removalNote?: (userId: string, assetId: string) => string | null;
  /** Tools for Flickers that are not capabilities (yet), by the tool id that switches them on in a Flicker's settings (features/umbra/config/umbra.ts). */
  toolGroups?: Record<string, ToolDef[]>;
  shelves?: LibraryShelf[];
  pictures?: PictureSource;
  approvals?: ApprovalDesk;
}

// The list is kept on globalThis, not in a plain variable: Next.js can load this file more than
// once (the code that starts the server and the code that answers a request are bundled apart),
// and every copy has to see the same list.
const store = globalThis as typeof globalThis & { __suitePlugins?: Map<string, Plugin> };
const registry = () => (store.__suitePlugins ??= new Map<string, Plugin>());

/** Called once at server start (instrumentation.ts). Registering an app again replaces its plugin. */
export function registerPlugins(list: readonly Plugin[]): void {
  for (const plugin of list) registry().set(plugin.app, plugin);
}

export const plugins = (): Plugin[] => [...registry().values()];

/** Every tool the apps offer under one tool id, in the order the apps are listed in features/plugins.ts. */
export const toolGroup = (id: string): ToolDef[] =>
  plugins().flatMap((p) => [...(p.capabilities ?? []).filter((c) => c.group === id).map(asTool), ...(p.toolGroups?.[id] ?? [])]);

/** One app's plugin, by its id. */
export const pluginOf = (app: string): Plugin | undefined => registry().get(app);

export const shelves = (): LibraryShelf[] => plugins().flatMap((p) => p.shelves ?? []);

function first<K extends 'pictures' | 'approvals'>(part: K, what: string): NonNullable<Plugin[K]> {
  for (const p of plugins()) {
    const found = p[part];
    if (found) return found;
  }
  throw new Error(`No app offers ${what}. Is it listed in features/plugins.ts, and has the server been restarted?`);
}

export const pictures = (): PictureSource => first('pictures', 'pictures');
export const approvals = (): ApprovalDesk => first('approvals', 'approval cards');
