// features/plugins.ts - the list of every app's plugin.
//
// This is the ONE file allowed to import from every app. Each app says what it offers the others in
// its own plugin.ts; this file only lists them, and instrumentation.ts registers the list when the
// server starts. The rules of the contract are in core/creators/plugin.ts.
//
// The order matters in one place: tools under the same tool id reach the model in this order.

import 'server-only';
import { SUITE_PLUGIN } from '@/core/creators';
import type { Plugin } from '@/core/creators/plugin';
import { AETHER_PLUGIN } from './aether/plugin';
import { ARIA_PLUGIN } from './aria/plugin';
import { ASTRA_PLUGIN } from './astra/plugin';
import { ECLIPSE_PLUGIN } from './eclipse/plugin';
import { EOS_PLUGIN } from './eos/plugin';
import { HALO_PLUGIN } from './halo/plugin';
import { PRISM_PLUGIN } from './prism/plugin';
import { UMBRA_PLUGIN } from './umbra/plugin';

export const PLUGINS: readonly Plugin[] = [PRISM_PLUGIN, ECLIPSE_PLUGIN, ASTRA_PLUGIN, HALO_PLUGIN, ARIA_PLUGIN, EOS_PLUGIN, AETHER_PLUGIN, SUITE_PLUGIN, UMBRA_PLUGIN];
