// core/creators/contract.ts - ONE tool contract for every creator action.
//
// A capability is defined once (name, JSON-schema inputs, which job kind it is, how it runs). A Flicker
// gets it as a tool (asTool), and the creator's own page or the Creator's Canvas can call `run` directly
// with the same arguments, so a person and a bot use exactly the same code. The model for the job comes
// from core/models/job-models.ts, with an optional per-call `model` argument.

import type { JobKind } from '@/core/models/job-models';
import type { ToolContext, ToolDef, ToolResult } from '@/features/umbra/server/types';

/** Who is calling: the profile and (for a bot) the Flicker. A page can pass botId: ''. */
export type CreatorContext = Pick<ToolContext, 'userId' | 'botId' | 'priority' | 'progress'>;

export interface Capability {
  /** The suite app it belongs to (the creator it is a plugin of). */
  app: 'prism' | 'astra' | 'suite';
  /** The function name the model calls. */
  toolName: string;
  jobKind: JobKind;
  /** What the model reads. */
  description: string;
  /** JSON Schema of the inputs. */
  parameters: Record<string, unknown>;
  label: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, ctx: CreatorContext) => Promise<ToolResult>;
}

export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export const params = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });

/** A capability as an Umbra tool. */
export const asTool = (c: Capability): ToolDef => ({
  schema: { type: 'function', function: { name: c.toolName, description: c.description, parameters: c.parameters } },
  label: c.label,
  run: (args, ctx) => c.run(args, ctx),
});
