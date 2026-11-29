'use client';

// The Flicker template, moved here from Halo: make the animation a Flicker looks like. It uses
// Halo's template engine (features/halo/server/templates.ts) and its preview and controls, then saves the
// animation as a look (POST /api/umbra/looks) and carries on to the "create a Flicker" form for
// the side of Umbra you came from: everyday Flickers, or Coders.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import LottiePreview from '../../../../features/halo/components/LottiePreview';
import TemplateControls from '../../../../features/halo/components/TemplateControls';
import { defaultValues, FLICKER_TEMPLATE, type LayerOptions, type TemplateLayers, type TemplateValues } from '@/features/halo/server/templates';
import { useUmbraMode } from './UmbraShell';

const ONLY_FLICKER = [FLICKER_TEMPLATE] as const;

export default function FlickerMaker() {
  const router = useRouter();
  // Which side of Umbra the look is for (the Helper/Coder switch): it decides where "Use this look" goes.
  const [mode] = useUmbraMode();
  const coder = mode === 'coder';
  // Until you type a name, it follows the side you're on.
  const [typedName, setName] = useState<string | null>(null);
  const name = typedName ?? (coder ? 'Coder' : 'Flicker');
  // useMemo/useState so the defaults are one object; a new one each render would restart the preview.
  const [values, setValues] = useState<TemplateValues>(() => defaultValues(FLICKER_TEMPLATE));
  const [layers, setLayers] = useState<TemplateLayers>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const animation = useMemo(() => FLICKER_TEMPLATE.build(values, name.trim() || FLICKER_TEMPLATE.name, layers), [values, name, layers]);

  const changeValue = (id: string, value: string | number | boolean) => setValues((all) => ({ ...all, [id]: value }));
  const changeLayer = (partId: string, change: Partial<LayerOptions>) =>
    setLayers((all) => ({ ...all, [partId]: { ...all[partId], ...change } as LayerOptions }));

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/umbra/looks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animation, color: String(values.color ?? '#a77bff') }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not save the look.');
      router.push(`/umbra/new?${coder ? 'mode=coder&' : ''}look=${encodeURIComponent(data.look)}`);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <main className="halo">
      <section className="halo-stage" aria-label="Preview">
        <LottiePreview animation={animation} />
        <input className="halo-name" aria-label="Look name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="halo-action is-main" onClick={save} disabled={saving}>
          {saving ? 'Saving...' : 'Use this look'}
        </button>
        {error && <p className="halo-note" role="alert">{error}</p>}
        <Link href="/umbra" className="umbra-back">Back to Umbra</Link>
      </section>
      <div className="halo-controls">
        <TemplateControls template={FLICKER_TEMPLATE} templates={ONLY_FLICKER} values={values} layers={layers} onChange={changeValue} onLayerChange={changeLayer} />
      </div>
    </main>
  );
}
