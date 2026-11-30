'use client';

// core/assets/Library.tsx - the library (/library): everything a person has made, from every creator.
//
// It reads the asset index (GET /api/assets, core/assets/assets.ts) and draws each asset with its
// own creator's preview (useCreatorView, core/creators/views.tsx), so this file knows nothing about
// how Prism or Eclipse works. By default it shows the latest of each chain: a picture that was
// edited, enlarged or animated is hidden behind what was made from it. Opening an asset shows it
// big, with what it was made from and what was made from it, so a chain can be walked either way.
//
// The page sits in the same frame as every app (AppShell), under Lumen's own mark. That frame is what
// gives the list a fixed height to scroll inside and keeps it clear of a phone's status bar; without
// it the page could not be scrolled at all (found 2026-11-29). The opened asset is one of the frame's
// `overlays`, outside the scrolling list, because the list's fade at the top would cut into it.

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useCreatorView, type AssetView } from '@/core/creators/views';
import AppShell from '@/core/shell/AppShell';

interface Relative {
  relation: string;
  asset: AssetView;
}
interface Detail {
  asset: AssetView;
  parents: Relative[];
  children: Relative[];
}

const TABS = [
  { id: '', name: 'All' },
  { id: 'image', name: 'Pictures' },
  { id: 'video', name: 'Videos' },
  { id: 'figure', name: '3D figures' },
  { id: 'font', name: 'Fonts' },
  { id: 'animation', name: 'Animations' },
  { id: 'sound', name: 'Sounds' },
  { id: 'plan', name: 'Plans' },
  { id: 'vector', name: 'Drawings' },
] as const;

const TYPE_NAME: Record<string, string> = { image: 'Picture', video: 'Video', figure: '3D figure', font: 'Font', animation: 'Animation', sound: 'Sound', vector: 'Drawing', shader: 'Shader', plan: 'Plan' };

// How a link reads from each end: "Edited from" on the newer thing, "Edited into" on the older one.
const FROM: Record<string, string> = { edit: 'Edited from', upscale: 'Enlarged from', cutout: 'Cut out from', animate: 'Animated from', smooth: 'Smoothed from', sound: 'Sound made for', trim: 'Trimmed from', to_3d: 'Made 3D from', from_sketch: 'Made from the sketch' };
const INTO: Record<string, string> = { edit: 'Edited into', upscale: 'Enlarged into', cutout: 'Cut out into', animate: 'Animated into', smooth: 'Smoothed into', sound: 'Given sound in', trim: 'Trimmed into', to_3d: 'Made 3D into', from_sketch: 'Became' };

const day = (iso: string) => {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
};

/** One asset drawn by its creator's preview, or a plain card when that creator has no preview. */
function Preview({ asset, large }: { asset: AssetView; large?: boolean }) {
  const view = useCreatorView(asset.plugin);
  if (!view) return <span className="asset-preview-note">{TYPE_NAME[asset.type] ?? asset.type}</span>;
  return <view.Preview asset={asset} large={large} />;
}

function Tile({ asset, onOpen, label }: { asset: AssetView; onOpen: (a: AssetView) => void; label?: string }) {
  return (
    <button type="button" className={`asset-tile is-${asset.type}`} onClick={() => onOpen(asset)}>
      <span className="asset-tile-preview">
        <Preview asset={asset} />
      </span>
      <span className="asset-tile-text">
        {label && <span className="asset-tile-label">{label}</span>}
        <span className="asset-tile-title">{asset.title || TYPE_NAME[asset.type] || 'Untitled'}</span>
        <span className="asset-tile-meta">
          {TYPE_NAME[asset.type] ?? asset.type} · {day(asset.createdAt)}
          {asset.madeBy === 'flicker' && ' · by a Flicker'}
        </span>
      </span>
    </button>
  );
}

function OpenAsset({ detail, onOpen, onClose }: { detail: Detail; onOpen: (a: AssetView) => void; onClose: () => void }) {
  const { asset, parents, children } = detail;
  const view = useCreatorView(asset.plugin);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="asset-open" role="dialog" aria-modal="true" aria-label={asset.title}>
      <button type="button" className="asset-open-backdrop" aria-label="Close" onClick={onClose} />
      <div className="asset-open-frame">
      {/* On the card's corner and outside what scrolls, so it is always on screen however long the card is. */}
      <button type="button" className="asset-open-close" aria-label="Close" onClick={onClose}>×</button>
      <div className="asset-open-card">
        <div className="asset-open-preview">
          <Preview asset={asset} large />
        </div>
        <div className="asset-open-side">
          <h2 className="asset-open-title">{asset.title || TYPE_NAME[asset.type]}</h2>
          <p className="asset-open-meta">
            {TYPE_NAME[asset.type] ?? asset.type} · {view?.name ?? asset.plugin} · {day(asset.createdAt)} · made by {asset.madeBy === 'flicker' ? 'a Flicker' : 'you'}
          </p>
          <div className="asset-open-actions">
            {view?.openUrl && <Link href={view.openUrl(asset)}>Open in {view.name}</Link>}
            {asset.status === 'done' && asset.type !== 'font' && <a href={`/api/assets/${asset.id}/file`} download>Download</a>}
            <button type="button" onClick={onClose}>Close</button>
          </div>
          {parents.length > 0 && (
            <section>
              <h3 className="asset-open-heading">Where it came from</h3>
              <div className="asset-open-chain">
                {parents.map((r) => <Tile key={`${r.relation}-${r.asset.id}`} asset={r.asset} onOpen={onOpen} label={FROM[r.relation] ?? 'Made from'} />)}
              </div>
            </section>
          )}
          {children.length > 0 && (
            <section>
              <h3 className="asset-open-heading">What was made from it</h3>
              <div className="asset-open-chain">
                {children.map((r) => <Tile key={`${r.relation}-${r.asset.id}`} asset={r.asset} onOpen={onOpen} label={INTO[r.relation] ?? 'Made into'} />)}
              </div>
            </section>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}

export default function Library() {
  const [assets, setAssets] = useState<AssetView[] | null>(null);
  const [error, setError] = useState('');
  const [type, setType] = useState<string>('');
  const [everyVersion, setEveryVersion] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);

  useEffect(() => {
    let cancelled = false;
    const query = new URLSearchParams({ limit: '600' });
    if (type) query.set('type', type);
    if (!everyVersion) query.set('latest', '1');
    fetch(`/api/assets?${query}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'Could not load your library.');
        if (!cancelled) {
          setAssets(data as AssetView[]);
          setError('');
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [type, everyVersion]);

  const open = useCallback((asset: AssetView) => {
    fetch(`/api/assets?id=${encodeURIComponent(asset.id)}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'Could not open that.');
        setDetail({ asset: data.asset, parents: data.parents, children: data.children });
      })
      .catch((err: Error) => setError(err.message));
  }, []);
  const close = useCallback(() => setDetail(null), []);
  // Opened on one thing (/library?asset=<id>, the link a Flicker's tool puts in the chat): show it straight away.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('asset');
    if (id) void Promise.resolve().then(() => open({ id } as AssetView));
  }, [open]);

  return (
    <AppShell appId="library" overlays={detail && <OpenAsset detail={detail} onOpen={open} onClose={close} />}>
    <main className="umbra">
      <div className="umbra-page asset-library">
        <Link href="/" className="umbra-back">← Home</Link>
        <h1 className="artifact-heading">Library</h1>
        <p className="asset-library-intro">Everything you’ve made, from every creator: pictures and videos from Prism, 3D figures from Eclipse, fonts from Astra, animations from Halo, sounds from Aria, plans from Eos, drawings from Aether.</p>

        <div className="artifact-bar">
          <div className="artifact-tabs" role="group" aria-label="Kind of thing">
            {TABS.map((t) => (
              <button key={t.id} type="button" aria-pressed={type === t.id} onClick={() => setType(t.id)}>
                {t.name}
              </button>
            ))}
          </div>
          <label className="asset-library-switch">
            <input type="checkbox" checked={everyVersion} onChange={(e) => setEveryVersion(e.target.checked)} />
            Show every version
          </label>
        </div>

        {error && <p className="umbra-error" role="alert">{error}</p>}
        {assets === null && !error && <p className="umbra-muted">Loading…</p>}
        {assets?.length === 0 && <p className="umbra-muted">Nothing here yet. Make a picture in Prism, a figure in Eclipse or a font in Astra and it will show up.</p>}

        <div className="asset-grid">
          {assets?.map((asset) => <Tile key={asset.id} asset={asset} onOpen={open} />)}
        </div>
      </div>
    </main>
    </AppShell>
  );
}
