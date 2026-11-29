'use client';

// The Flicker template as a look maker: make the animation a Flicker looks like. It uses Halo's
// template engine (features/halo/server/templates.ts) and its preview and controls. What happens to
// the finished animation is up to the host around it (core/creators/look-maker.tsx): on
// /umbra/looks/new that is Umbra, which saves it as a look and carries on to the Flicker form.

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useLookMakerHost } from '@/core/creators/look-maker';
import { defaultValues, FLICKER_TEMPLATE, type LayerOptions, type TemplateLayers, type TemplateValues } from '@/features/halo/server/templates';
import LottiePreview from './LottiePreview';
import TemplateControls from './TemplateControls';

const ONLY_FLICKER = [FLICKER_TEMPLATE] as const;

export default function LookMaker() {
  const host = useLookMakerHost();
  // Until you type a name, it follows the host's (for Umbra: the side you're on).
  const [typedName, setName] = useState<string | null>(null);
  const name = typedName ?? host.defaultName;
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
      await host.save(animation, String(values.color ?? '#a77bff'));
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
        <Link href={host.back.href} className="umbra-back">{host.back.label}</Link>
      </section>
      <div className="halo-controls">
        <TemplateControls template={FLICKER_TEMPLATE} templates={ONLY_FLICKER} values={values} layers={layers} onChange={changeValue} onLayerChange={changeLayer} />
      </div>
    </main>
  );
}
