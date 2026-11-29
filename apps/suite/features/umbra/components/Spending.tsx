'use client';

// /umbra/spending — this month's spending on online ("cloud") models, for everyone in the house
// together, in three separate pots (core/models/cloud-budget.ts): Claude, Cloud Fish and Prism's
// cloud models. Each has a monthly limit you can change here; once a pot reaches its limit its jobs
// are refused until the 1st. The numbers are the app's own estimates, not a bill.

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useUmbraSidebar } from './UmbraShell';

type PotId = 'claude' | 'chat' | 'prism';
interface Pot { name: string; spentUsd: number; limitUsd: number; leftUsd: number; onPace: boolean }
interface Summary {
  month: string;
  resets: string;
  monthGone: number;
  pots: Record<PotId, Pot>;
  recent: { pot: PotId; usd: number; what: string; at: string }[];
}

const ORDER: PotId[] = ['claude', 'chat', 'prism'];
const ABOUT: Record<PotId, string> = {
  claude: 'Flickers set to Claude Sonnet or Haiku. Paid from the API credit that comes with your Claude plan.',
  chat: 'Flickers set to Cloud Fish, Kimi Fish or Auto. Paid from your Ollama plan’s monthly allowance.',
  prism: 'Cloud Painting and Cloud Movies in Prism. Paid from prepaid Comfy credits.',
};
const dollars = (usd: number) => `$${usd.toFixed(2)}`;
/** A tiny amount still shows as something: "$0.0004", not "$0.00". */
const small = (usd: number) => (usd > 0 && usd < 0.0001 ? 'under $0.0001' : usd < 0.01 ? `$${usd.toFixed(4)}` : dollars(usd));

export default function Spending() {
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<PotId | null>(null);

  useEffect(() => {
    fetch('/api/cloud-spending', { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error ?? 'Could not load the spending.');
        setData(body);
      })
      .catch((err: Error) => setError(err.message));
  }, []);

  const changeLimit = async (pot: PotId) => {
    if (!data) return;
    const asked = window.prompt(`Monthly limit for ${data.pots[pot].name}, in dollars (0 switches it off)`, String(data.pots[pot].limitUsd));
    if (asked === null) return;
    const limitUsd = Number(asked.replace(/[$,\s]/g, ''));
    if (!Number.isFinite(limitUsd) || limitUsd < 0) return setError('Type a number of dollars, like 100.');
    setSaving(pot);
    setError('');
    const res = await fetch('/api/cloud-spending', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pot, limitUsd }) });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.pots) setData(body);
    else setError(body?.error ?? 'Could not change the limit.');
    setSaving(null);
  };

  useUmbraSidebar({
    title: 'Umbra',
    items: [
      { label: 'Your Flickers', href: '/umbra' },
      { label: 'Inbox', href: '/umbra/inbox' },
      { label: 'Memory', href: '/umbra/memory' },
    ],
  });

  return (
    <main className="umbra">
      <div className="umbra-page umbra-spending">
        <Link href="/umbra" className="umbra-back">← Your Flickers</Link>
        <h1>Online spending</h1>
        <p className="umbra-muted">
          What the online models have cost this month, for everyone in the house together. Models that run on
          this PC are free and never counted. These are the app’s own estimates, not a bill.
          {data && ` The tallies start again on ${data.resets}.`}
        </p>
        {error && <p className="umbra-error" role="alert">{error}</p>}
        {data === null && !error && <p className="umbra-muted">Loading…</p>}
        {data && (
          <>
            <ul className="umbra-spend-pots">
              {ORDER.filter((id) => data.pots[id]).map((id) => {
                const pot = data.pots[id];
                const used = pot.limitUsd > 0 ? Math.min(1, pot.spentUsd / pot.limitUsd) : 0;
                const off = pot.limitUsd === 0;
                return (
                  <li key={id} className="umbra-spend-pot">
                    <div className="umbra-spend-top">
                      <h2>{pot.name}</h2>
                      <span className="umbra-spend-amount">{off ? 'Switched off' : `${dollars(pot.spentUsd)} of ${dollars(pot.limitUsd)}`}</span>
                    </div>
                    <div className="umbra-spend-bar" role="img" aria-label={off ? 'Switched off' : `${Math.round(used * 100)}% of the limit used`}>
                      {used > 0 && <span style={{ width: `${used * 100}%` }} className={used >= 1 ? 'is-full' : ''} />}
                      {/* A mark at how much of the month has gone: spending left of it is on pace. */}
                      {!off && <i style={{ left: `${Math.min(100, data.monthGone * 100)}%` }} title="How much of the month has gone" />}
                    </div>
                    <p className="umbra-muted">{ABOUT[id]}</p>
                    <div className="umbra-spend-foot">
                      <span className="umbra-muted">
                        {off ? 'Set a limit above $0 to use it.' : used >= 1 ? 'Limit reached: refused until it starts again.' : `${dollars(pot.leftUsd)} left${pot.onPace ? '' : ' · spending faster than the month is passing'}`}
                      </span>
                      <button type="button" className="umbra-conversation-act" disabled={saving === id} onClick={() => void changeLimit(id)}>Change limit</button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <section className="umbra-spend-recent">
              <h2>Latest</h2>
              {data.recent.length === 0 ? (
                <p className="umbra-muted">Nothing spent yet this month.</p>
              ) : (
                <ul>
                  {data.recent.map((entry, index) => (
                    <li key={index}>
                      <span>{entry.what}</span>
                      <span className="umbra-muted">{small(entry.usd)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
