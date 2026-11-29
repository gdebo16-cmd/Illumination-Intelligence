'use client';

// /umbra/rebuild — the "Rebuild the live app" button (core/suite/rebuild.ts). It does what typing
// `suite rebuild` at the PC does, so code changes can be put live from a phone. While a rebuild is
// going the page asks how it is doing every few seconds. If this page is itself the live app, the
// app goes away for a minute near the end; the page keeps asking until it is back.

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useUmbraSidebar } from './UmbraShell';

interface Status {
  status: 'never' | 'running' | 'done' | 'failed';
  startedAt: string | null;
  updatedAt: string | null;
  liveBuild: string;
  log: string[];
  servedBy: 'dev' | 'live';
}

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');

export default function Rebuild() {
  const [data, setData] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [away, setAway] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/suite/rebuild', { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? 'Could not check on the rebuild.');
      setData(body);
      setAway(false);
      return body as Status;
    } catch (err) {
      // The live app restarts itself near the end of a rebuild: not an error, just wait.
      setAway(true);
      if (!(err instanceof TypeError)) setError((err as Error).message);
      return null;
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      const now = await load();
      if (stopped) return;
      // Keep asking while one is going, or while the app is away restarting.
      if (!now || now.status === 'running') timer.current = window.setTimeout(tick, 4000);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer.current);
    };
  }, [load]);

  const start = async () => {
    if (!window.confirm('Rebuild the live app now? It takes a few minutes. The app keeps running until the new version is ready, then restarts once.')) return;
    setError('');
    const res = await fetch('/api/suite/rebuild', { method: 'POST' });
    const body = await res.json().catch(() => null);
    if (!res.ok) return setError(body?.error ?? 'Could not start the rebuild.');
    setData(body);
    const tick = async () => {
      const now = await load();
      if (!now || now.status === 'running') timer.current = window.setTimeout(tick, 4000);
    };
    timer.current = window.setTimeout(tick, 4000);
  };

  useUmbraSidebar({
    title: 'Umbra',
    items: [
      { label: 'Your Flickers', href: '/umbra' },
      { label: 'Online spending', href: '/umbra/spending' },
    ],
  });

  const running = data?.status === 'running';
  return (
    <main className="umbra">
      <div className="umbra-page umbra-rebuild">
        <Link href="/umbra" className="umbra-back">← Your Flickers</Link>
        <h1>Rebuild the live app</h1>
        <p className="umbra-muted">
          Code changes only reach the live app (the one your phone normally uses) after a rebuild. This builds the
          new version beside the running one, switches to it, and switches back if it doesn’t come up. A failed
          build changes nothing.
        </p>
        {error && <p className="umbra-error" role="alert">{error}</p>}
        {data && (
          <p className="umbra-rebuild-state">
            {data.status === 'never' && 'No rebuild has been started from here yet.'}
            {running && `Rebuilding since ${clock(data.startedAt)}. This takes a few minutes.`}
            {data.status === 'done' && `Last rebuild finished at ${clock(data.updatedAt)}. The live app is on the new version.`}
            {data.status === 'failed' && `The last rebuild (${clock(data.startedAt)}) did not finish. The live app is still on the version it had. The details are below.`}
            {away && ' The app is restarting; this page will catch up in a moment.'}
          </p>
        )}
        <button type="button" className="umbra-primary" disabled={!data || running} onClick={() => void start()}>
          {running ? 'Rebuilding…' : 'Rebuild now'}
        </button>
        {data && (
          <p className="umbra-muted umbra-rebuild-note">
            You are looking at the {data.servedBy === 'dev' ? 'development copy' : 'live app'}. The live app is running build “{data.liveBuild}”.
          </p>
        )}
        {data && data.log.length > 0 && data.status !== 'never' && (
          <pre className="umbra-rebuild-log" aria-label="What the rebuild printed">{data.log.join('\n')}</pre>
        )}
      </div>
    </main>
  );
}
