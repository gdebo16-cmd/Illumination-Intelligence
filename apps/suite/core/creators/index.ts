// core/creators/index.ts - the shared capability registry. Flickers (features/umbra/server/tools.ts) and, later, the
// Creator's Canvas plugins read the same list. Add a creator's actions here once.

import { asTool, type Capability } from './contract';
import { prismEdit, prismGenerate } from './prism';
import { listCreations } from './library';
import { creativeCode } from './code';

export const CAPABILITIES: readonly Capability[] = [prismGenerate, prismEdit, listCreations, creativeCode];
export const capabilityByName = (name: string) => CAPABILITIES.find((c) => c.toolName === name);

/** Tool groups for the Flicker form: "make_image" (paint) and "creator" (edit, library, creative code). */
export const PAINT_TOOLS = [asTool(prismGenerate)];
export const CREATOR_TOOLS = [asTool(prismEdit), asTool(listCreations), asTool(creativeCode)];
