import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { ASSET_TYPES, assetFiles, assetRecipe, assetRelatives, getAsset, listAssets, type AssetType } from '@/core/assets/assets';

// GET /api/assets[?type=image|video|font|figure|…][&plugin=prism|eclipse|astra][&latest=1][&limit=200]
//   The signed-in profile's assets from every creator, newest first (core/assets/assets.ts).
//   latest=1 leaves out anything that something else was made from, so each chain shows once.
// GET /api/assets?id=<asset id>
//   One asset, with what it was made from (parents), what was made from it (children), how it was
//   made (recipe) and where a browser can show it (previewUrl). Its file: /api/assets/<id>/file.
export async function GET(req: Request) {
  // Run on every request, not answered from a saved copy. (The list itself can be up to two seconds behind.)
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();

  const params = new URL(req.url).searchParams;
  const id = params.get('id');
  if (id) {
    const asset = getAsset(userId, id);
    if (!asset) return NextResponse.json({ error: 'That asset wasn’t found.' }, { status: 404 });
    return NextResponse.json({ asset, ...assetRelatives(userId, id), recipe: assetRecipe(userId, id), previewUrl: assetFiles(userId, id)?.previewUrl ?? null });
  }

  const type = params.get('type');
  if (type && !ASSET_TYPES.includes(type as AssetType)) {
    return NextResponse.json({ error: `type must be one of: ${ASSET_TYPES.join(', ')}.` }, { status: 400 });
  }
  const limit = Number(params.get('limit')) || undefined;
  return NextResponse.json(listAssets(userId, { type: (type as AssetType) || undefined, plugin: params.get('plugin') || undefined, latest: params.get('latest') === '1', limit }));
}
