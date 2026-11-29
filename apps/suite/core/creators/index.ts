// core/creators/index.ts - the tools core itself offers Flickers, as a plugin like any app's.
//
// Most creator tools belong to an app and arrive through that app's plugin (features/<app>/plugin.ts).
// These belong to no app: looking up what the person has made (the apps supply the shelves), asking
// a local model for creative code, and renaming or deleting a made thing (each app's plugin does the
// renaming and deleting of its own things). They are switched on by the "creator" tool id.

import { asTool } from './contract';
import { creativeCode } from './code';
import { deleteAssetsTool, listCreations, renameAssetTool } from './library';
import type { Plugin } from './plugin';

// Renaming and deleting made things (library.ts). Any Flicker that makes things may tidy up after
// itself, so they come with all three "maker" tool ids. Deleting asks the person first.
const TIDY = [asTool(renameAssetTool), asTool(deleteAssetsTool)];

export const SUITE_PLUGIN: Plugin = {
  app: 'suite',
  toolGroups: { creator: [asTool(listCreations), asTool(creativeCode), ...TIDY], make_image: TIDY, eclipse: TIDY },
};
