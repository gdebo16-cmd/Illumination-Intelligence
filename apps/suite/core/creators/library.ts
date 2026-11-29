// core/creators/library.ts - read-only look at what the user has made, for a Flicker to pick from.
//
// Core does not know what there is to look up. Each app puts its own "shelves" in its plugin
// (pictures, styles and painters from Prism, fonts from Astra, figures from Eclipse), and this one
// tool lists whichever shelf the model asks for (core/creators/plugin.ts).

//
// Two more tools tidy up: rename_asset gives a made thing a new name, and delete_assets deletes
// made things for good. Deleting always shows the person a card first, naming each thing, and
// nothing goes until they press Approve (./approvals.ts).

import { deleteAsset, getAsset, removalOf, renameAsset, type Asset, type AssetType } from '@/core/assets/assets';
import { askFirst, setApprovalOutcome } from './approvals';
import { params, str, type Capability } from './contract';
import { shelves } from './plugin';

const kinds = () => shelves().map((s) => s.kind);

export const listCreations: Capability = {
  app: 'suite',
  toolName: 'list_creations',
  jobKind: 'image',
  // Read when a Flicker's tools are put together, by which time every app's plugin is registered.
  get description() {
    return `Look up what the user has in the suite: ${shelves().map((s) => `kind "${s.kind}" (${s.help})`).join(', ')}.`;
  },
  get parameters() {
    return params({ kind: { type: 'string', enum: kinds() } }, ['kind']);
  },
  label: (a) => `Looking up ${str(a.kind) || 'creations'}`,
  readOnly: true,
  run: async (a, ctx) => {
    const kind = str(a.kind);
    const shelf = shelves().find((s) => s.kind === kind);
    if (!shelf) throw new Error(`kind must be one of: ${kinds().join(', ')}.`);
    const lines = await shelf.list(ctx);
    const output = lines.length ? lines.join('\n') : `Nothing yet in "${kind}".`;
    return { output, summary: `${lines.length} ${kind}` };
  },
};

// ------------------------------------------------------------------ tidying up

/** What each kind of asset is called in a sentence. */
const WORDS: Record<AssetType, string> = { image: 'picture', video: 'video', font: 'font', animation: 'animation', figure: '3D figure', sound: 'sound', vector: 'drawing', shader: 'shader', plan: 'plan' };
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const named = (asset: Asset) => `${WORDS[asset.type]} “${asset.title.slice(0, 70) || 'untitled'}”`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** The most things one card may ask about: few enough to read every line before pressing Approve. */
const MOST_AT_ONCE = 20;

export const renameAssetTool: Capability = {
  app: 'suite',
  toolName: 'rename_asset',
  description:
    'Give one of the user’s made things (a picture, video, sound, 3D figure, font or animation) a new name. The name is what the Library and list_creations show. How the thing was made (its prompt and settings) is kept. Get the id from list_creations or from the tool that made it.',
  parameters: params(
    {
      id: { type: 'string', description: 'The id of the thing to rename.' },
      name: { type: 'string', description: 'The new name, short and plain, e.g. "Castle gate at dusk".' },
    },
    ['id', 'name'],
  ),
  label: (a) => `Renaming to “${str(a.name).slice(0, 40)}”`,
  run: async (a, ctx) => {
    const before = getAsset(ctx.userId, str(a.id));
    if (!before) throw new Error('Nothing with that id was found. Use list_creations to get the id.');
    const after = renameAsset(ctx.userId, before.id, str(a.name));
    return { output: `Renamed the ${WORDS[after.type]} from “${before.title.slice(0, 70)}” to “${after.title}”.`, summary: `Now “${after.title.slice(0, 50)}”`, assets: [after.id] };
  },
};

/** The ids a model passed: a list, or one string with the ids apart by commas or spaces. */
const idList = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).map((id) => str(id)).filter(Boolean))];

export const deleteAssetsTool: Capability = {
  app: 'suite',
  toolName: 'delete_assets',
  description:
    `Delete things the user has made (pictures, videos, sounds, 3D figures, fonts, animations) for good, up to ${MOST_AT_ONCE} at a time. The user is shown a card that names each one and must press Approve; nothing is deleted until they do, so call this as soon as they ask and do not ask them again in words. Deleted things cannot be brought back. Only delete what the user asked to have deleted. Get the ids from list_creations.`,
  parameters: params({ ids: { type: 'array', items: { type: 'string' }, description: 'The ids of the things to delete.' } }, ['ids']),
  label: (a) => {
    const count = idList(a.ids).length;
    return count === 1 ? 'Asking to delete one thing' : `Asking to delete ${count} things`;
  },
  run: async (a, ctx) => {
    const ids = idList(a.ids);
    if (!ids.length) throw new Error('Give the ids of the things to delete.');
    if (ids.length > MOST_AT_ONCE) throw new Error(`That is ${ids.length} things. Delete at most ${MOST_AT_ONCE} at a time, so the user can read what they are approving.`);

    // Sort what was asked for into what can go and what cannot, before anyone is asked anything.
    const going: { asset: Asset; note: string | null }[] = [];
    const left: string[] = [];
    for (const id of ids) {
      const asset = getAsset(ctx.userId, id);
      if (!asset) left.push(`${id}: nothing with that id was found`);
      else if (asset.status === 'working') left.push(`${named(asset)}: still being made (stop it with cancel_job, or wait)`);
      else {
        const removal = removalOf(ctx.userId, asset);
        if (removal.possible) going.push({ asset, note: removal.note });
        else left.push(`${named(asset)}: its app cannot delete it from here yet`);
      }
    }
    const leftOut = left.length ? ` Not deleted: ${left.join('; ')}.` : '';
    if (!going.length) return { output: `Nothing was deleted.${leftOut}`, summary: 'Nothing to delete' };

    const one = going.length === 1;
    const detail = [
      ...going.flatMap(({ asset, note }) => [`${capital(WORDS[asset.type])}: “${asset.title.slice(0, 90) || 'untitled'}” (made ${day(asset.createdAt)})`, ...(note ? [`   ${note}`] : [])]),
      `${one ? 'It is' : 'They are'} deleted for good and cannot be brought back. Things made from ${one ? 'it' : 'them'} are kept.`,
    ];
    const asked = await askFirst(ctx, one ? `Delete this ${WORDS[going[0].asset.type]}?` : `Delete these ${going.length} things?`, detail, 'the deleting');
    if ('result' in asked) return asked.result;

    const done: string[] = [];
    for (const { asset } of going) {
      const result = deleteAsset(ctx.userId, asset.id);
      if (result === 'deleted') done.push(named(asset));
      else left.push(`${named(asset)}: ${result === 'working' ? 'still being made' : 'it was already gone'}`);
    }
    const summary = done.length === 1 ? 'Deleted 1 thing' : `Deleted ${done.length} things`;
    const approval = setApprovalOutcome(asked.view.id, 'done', summary) ?? asked.view;
    return { output: `The user approved. Deleted for good: ${done.join('; ') || 'nothing'}.${left.length ? ` Not deleted: ${left.join('; ')}.` : ''}`, summary, approval };
  },
};
