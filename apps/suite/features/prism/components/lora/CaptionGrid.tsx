'use client';
import { useState } from 'react';
import type { LoraImage } from '@/features/prism/server/lora/projects';
import { api, sendJson } from './api';

// A grid of the project's pictures, each with its caption to read and fix. A caption is saved when
// you click out of its box (PUT /api/lora/projects/<id>/captions).
export default function CaptionGrid({
  projectId,
  images,
  locked,
  reload,
}: {
  projectId: string;
  images: LoraImage[];
  locked: boolean;
  reload: () => Promise<void>;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const save = async (image: LoraImage) => {
    const draft = drafts[image.name];
    if (draft === undefined || draft === image.caption) return;
    try {
      await api(`/projects/${projectId}/captions`, sendJson('PUT', { name: image.name, caption: draft }));
      setDrafts(({ [image.name]: _saved, ...rest }) => rest);
      setError('');
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!images.length) return null;
  return (
    <>
      {error && <p className="prism-error" role="alert">{error}</p>}
      <ul className="lora-grid">
        {images.map((image) => (
          <li key={image.name} className="lora-card">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/lora/projects/${projectId}/images?name=${encodeURIComponent(image.name)}&w=320`} alt={image.name} loading="lazy" />
            <textarea
              value={drafts[image.name] ?? image.caption}
              placeholder="No caption yet"
              disabled={locked}
              rows={4}
              aria-label={`Caption for ${image.name}`}
              onChange={(e) => setDrafts((d) => ({ ...d, [image.name]: e.target.value }))}
              onBlur={() => void save(image)}
            />
          </li>
        ))}
      </ul>
    </>
  );
}