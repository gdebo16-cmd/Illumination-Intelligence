// core/creators/index.ts - the tools core itself offers Flickers, as a plugin like any app's.
//
// Most creator tools belong to an app and arrive through that app's plugin (features/<app>/plugin.ts).
// These two belong to no app: looking up what the person has made (the apps supply the shelves) and
// asking a local model for creative code. They are switched on by the "creator" tool id.

import { asTool } from './contract';
import { creativeCode } from './code';
import { listCreations } from './library';
import type { Plugin } from './plugin';

export const SUITE_PLUGIN: Plugin = {
  app: 'suite',
  toolGroups: { creator: [asTool(listCreations), asTool(creativeCode)] },
};
