// core/creators/contract.ts - ONE tool contract for every creator action.
//
// A capability is defined once (name, JSON-schema inputs, which job kind it is, how it runs). A Flicker
// gets it as a tool (asTool), and the creator's own page or the Creator's Canvas can call `run` directly
// with the same arguments, so a person and a bot use exactly the same code. The model for the job comes
// from core/models/job-models.ts, with an optional per-call `model` argument.

import type { JobKind } from '@/core/models/job-models';
import type { ToolContext, ToolDef, ToolResult } from './types';

/** Who is calling: the profile and (for a bot) the Flicker. A page can pass botId: ''. */
export type CreatorContext = ToolContext;

export interface Capability {
  /** The suite app it belongs to (its folder in features/), or "suite" for one that core offers itself. */
  app: string;
  /** The function name the model calls. */
  toolName: string;
  /** The tool id in a Flicker's settings that switches it on (features/umbra/config/umbra.ts), e.g. "make_image". */
  group?: string;
  /** The kind of job, when it picks its model through core/models/job-models.ts. */
  jobKind?: JobKind;
  /** What the model reads. */
  description: string;
  /** JSON Schema of the inputs. */
  parameters: Record<string, unknown>;
  label: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, ctx: CreatorContext) => Promise<ToolResult>;
  /** True when it only looks and changes nothing (see ToolDef.readOnly in types.ts). */
  readOnly?: boolean;
}

export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export const params = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });

/** A capability as an Umbra tool. */
export const asTool = (c: Capability): ToolDef => ({
  // Read each time it is asked for: list_creations' description depends on which apps are plugged in.
  get schema() {
    return { type: 'function' as const, function: { name: c.toolName, description: c.description, parameters: c.parameters } };
  },
  label: c.label,
  run: (args, ctx) => c.run(args, ctx),
  readOnly: c.readOnly,
});
