'use client';
import { useRef, useState } from 'react';
import { LORA_BASES } from '@/features/prism/config/lora-bases';
import type { ProjectState } from '@/features/prism/server/lora/state';
import { ApiError, api, sendJson } from './api';
import Arrow from './Arrow';
import CaptionGrid from './CaptionGrid';

// One project, in steps:
//   1. Pictures   POST /api/lora/projects/<id>/images       add 15 to 40 example pictures
//   2. Captions   POST /api/lora/projects/<id>/job          { action: 'caption' }, then edit them in the grid
//   3. Train      POST /api/lora/projects/<id>/job          { action: 'train' | 'cancel', rank, steps, allowDownload }
//   4. Result     (the job's message: the LoRA is copied to ComfyUI and listed in Prism's Art style)

export default function ProjectView({ state, reload }: { state: ProjectState; reload: () => Promise<void> }) {
  const { project, images, job, gpu, files, limits } = state;
  const base = LORA_BASES.find((b) => b.id === project.base);
  const running = job.state?.status === 'running';
  const fileInput = useRef<HTMLInputElement>(null);

  const [rank, setRank] = useState(state.settings.rank);
  const [steps, setSteps] = useState(state.settings.steps);
  const [recaption, setRecaption] = useState(false);
  // Who writes the captions: Ollama's vision model (already on this computer) or AI Toolkit's Qwen3-VL (a download).
  const [engine, setEngine] = useState<'ollama' | 'qwen3vl'>('ollama');
  const [allowDownload, setAllowDownload] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [reasons, setReasons] = useState<string[]>([]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem('');
    setReasons([]);
    try {
      await work();
    } catch (err) {
      setProblem((err as Error).message);
      if (err instanceof ApiError) setReasons(err.reasons);
    } finally {
      setBusy(false);
      await reload();
    }
  };

  const upload = (list: FileList | null) => {
    if (!list?.length) return;
    const form = new FormData();
    for (const file of Array.from(list)) form.append('images', file);
    void run(async () => {
      const res = await fetch(`/api/lora/projects/${project.id}/images`, { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as { error?: string; problems?: string[] };
      if (!res.ok) throw new Error(data.error ?? data.problems?.join(' ') ?? 'The upload failed.');
      if (data.problems?.length) setProblem(data.problems.join(' '));
      if (fileInput.current) fileInput.current.value = '';
    });
  };

  const job$ = (body: Record<string, unknown>) => () => api(`/projects/${project.id}/job`, sendJson('POST', body));
  const captioned = images.filter((i) => i.caption).length;
  const needsDownload = files.needsDownload.length > 0;
  const lockReasons = gpu.reasons;
  const captionBlocked = engine === 'ollama' ? !state.ollamaReady : !state.captionerReady && !allowDownload;
  const trainDisabled = busy || running || Boolean(state.trainBlocked) || lockReasons.length > 0 || (needsDownload && !allowDownload);
  const p = job.progress;
  const percent = p && p.total ? Math.min(100, Math.round((p.step / p.total) * 100)) : 0;
  const finished = job.state && job.state.status !== 'running' ? job.state : null;

  return (
    <div className="lora-project-view">
      <h2>{project.name}</h2>
      <p className="prism-note">
        {base?.name} · trigger word “{project.trigger}” (it goes in front of your prompt; Prism adds it for you when you pick this LoRA).
      </p>

      {/* ------------------------------------------------------------ 1. pictures */}
      <section className="lora-step">
        <h3>1 · Pictures <span>{images.length} of {limits.min}–{limits.recommendedMax}</span></h3>
        <p className="prism-note">
          Pictures that show the look you want (.jpg, .png or .webp). Fifteen is the least; forty is plenty. They stay on this
          computer, in the lora-datasets folder.
        </p>
        <input
          ref={fileInput}
          className="lora-file"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          disabled={busy || running}
          onChange={(e) => upload(e.target.files)}
          aria-label="Add pictures"
        />
        {images.length > limits.recommendedMax && (
          <p className="prism-note">More than {limits.recommendedMax} pictures works, but training takes longer for little gain.</p>
        )}
      </section>

      {/* ------------------------------------------------------------ 2. captions */}
      <section className="lora-step">
        <h3>2 · Captions <span>{captioned} of {images.length}</span></h3>
        <p className="prism-note">
          A vision model writes a sentence about each picture. Read them and fix anything wrong; the trigger word is added for you
          during training.
        </p>
        <select className="prism-select" value={engine} onChange={(e) => setEngine(e.target.value as 'ollama' | 'qwen3vl')} disabled={running} aria-label="Who writes the captions">
          <option value="ollama">Gemma 4 12B in Ollama (already on this computer)</option>
          <option value="qwen3vl">AI Toolkit’s Qwen3-VL 4B (needs a download of about 9 GB)</option>
        </select>
        <div className="lora-action">
          <button
            type="button"
            className="lora-go"
            disabled={busy || running || !images.length || lockReasons.length > 0 || captionBlocked}
            onClick={() => void run(job$({ action: 'caption', recaption, engine, allowDownload }))}
            aria-label="Write captions"
            title="Write captions"
          >
            <Arrow />
          </button>
          <span>Write captions</span>
          <label className="lora-check">
            <input type="checkbox" checked={recaption} onChange={(e) => setRecaption(e.target.checked)} /> redo ones that already have one
          </label>
        </div>
        {engine === 'ollama' && !state.ollamaReady && <p className="prism-error">Ollama isn’t running, or doesn’t have Gemma 4 12B.</p>}
        {engine === 'qwen3vl' && !state.captionerReady && (
          <label className="lora-check">
            <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} />
            The Qwen3-VL 4B files aren’t on this computer. Let this run download them (about 9 GB) from Hugging Face. Off = nothing is downloaded.
          </label>
        )}
        <CaptionGrid projectId={project.id} images={images} locked={running || busy} reload={reload} />
      </section>

      {/* ------------------------------------------------------------ 3. train */}
      <section className="lora-step">
        <h3>3 · Train</h3>
        <div className="lora-settings">
          <label>
            Rank
            <select className="prism-select" value={rank} onChange={(e) => setRank(Number(e.target.value))} disabled={running}>
              <option value={16}>16 (a style)</option>
              <option value={32}>32 (more detail)</option>
            </select>
          </label>
          <label>
            Steps
            <input className="prism-select" type="number" min={200} max={4000} step={100} value={steps} onChange={(e) => setSteps(Number(e.target.value))} disabled={running} />
          </label>
        </div>
        <p className="prism-note">Batch size 1, learning rate 1e-4, alpha = rank, text embeddings cached, test pictures off.</p>

        <div className="lora-files">
          {files.local.map((f) => <span key={f} className="lora-file-ok">✓ {f}</span>)}
          {files.needsDownload.map((f) => <span key={f} className="lora-file-missing">⚠ {f} — not on this computer</span>)}
        </div>
        {needsDownload && (
          <label className="lora-check">
            <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} />
            Let this one run download the missing files from Hugging Face. Off = nothing is downloaded and the run can’t go online.
          </label>
        )}

        {gpu.warnings.map((w) => <p key={w} className="prism-note">{w}</p>)}
        {lockReasons.map((r) => <p key={r} className="prism-error">{r}</p>)}
        {state.trainBlocked && !running && <p className="prism-note">{state.trainBlocked}</p>}

        <div className="lora-action">
          <button
            type="button"
            className="lora-go"
            disabled={trainDisabled}
            onClick={() => void run(job$({ action: 'train', rank, steps, allowDownload }))}
            aria-label="Start training"
            title="Start training"
          >
            <Arrow />
          </button>
          <span>Start training</span>
          {running && (
            <button type="button" className="lora-stop" disabled={busy} onClick={() => void run(job$({ action: 'cancel' }))}>
              Stop
            </button>
          )}
        </div>
        {problem && <p className="prism-error" role="alert">{problem}</p>}
        {reasons.length > 0 && (
          <ul className="lora-warning">
            {reasons.map((r) => <li key={r}>{r}</li>)}
          </ul>
        )}

        {running && (
          <div className="lora-progress" role="status">
            <strong>{job.state?.kind === 'train' ? 'Training' : 'Captioning'}…</strong>
            {p && p.total > 0 ? (
              <>
                <progress max={100} value={percent} />
                <span>
                  step {p.step} of {p.total} ({percent}%){p.loss !== null ? ` · loss ${p.loss.toExponential(2)}` : ''}
                </span>
              </>
            ) : (
              <span>{p?.line || 'Starting (loading the model takes a few minutes)…'}</span>
            )}
          </div>
        )}
      </section>

      {/* ------------------------------------------------------------ 4. result */}
      {finished && (
        <section className="lora-step" role="status">
          <h3>4 · Result</h3>
          <p className={finished.status === 'done' ? 'prism-note' : 'prism-error'}>
            {finished.kind === 'train' ? 'Training' : 'Captioning'}: {finished.status}. {finished.message}
          </p>
        </section>
      )}

      {state.yaml && (
        <details className="lora-yaml">
          <summary>The AI Toolkit settings file this will use</summary>
          <pre>{state.yaml}</pre>
        </details>
      )}
    </div>
  );
}