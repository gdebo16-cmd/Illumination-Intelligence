'use client';

// "Notifications" switch in Umbra's side panel: asks this phone / browser to send a push when a
// Flicker needs your OK (lib/umbra/push.ts, public/sw.js). On iPhone it only works from the Home
// Screen app (iOS 16.4+), so Safari's own tab gets a hint instead of the button.

import { useCallback, useEffect, useState } from 'react';

type State = 'checking' | 'unsupported' | 'needs-install' | 'unavailable' | 'blocked' | 'off' | 'on';

function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = (base64Url + '='.repeat((4 - (base64Url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function register(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready;
}

export default function PushToggle() {
  const [state, setState] = useState<State>('checking');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  const check = useCallback(async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      setState(/iPhone|iPad|iPod/.test(navigator.userAgent) ? 'needs-install' : 'unsupported');
      return;
    }
    if (Notification.permission === 'denied') {
      setState('blocked');
      return;
    }
    try {
      const reg = await register();
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        // Keep the server's copy fresh (it forgets a device that stops answering).
        void fetch('/api/umbra/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      }
      setState(sub && Notification.permission === 'granted' ? 'on' : 'off');
    } catch {
      setState('unavailable');
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const enable = async () => {
    setBusy(true);
    setNote('');
    try {
      // Must be asked straight from the tap, or iOS ignores it.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      const info = (await (await fetch('/api/umbra/push')).json()) as { publicKey?: string | null };
      if (!info.publicKey) {
        setNote('Notifications aren’t set up on the server yet.');
        return;
      }
      const reg = await register();
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(info.publicKey) }));
      const res = await fetch('/api/umbra/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      if (!res.ok) throw new Error('save failed');
      setState('on');
      await fetch('/api/umbra/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ test: true }) });
    } catch {
      setNote('Couldn’t turn notifications on. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    setNote('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch('/api/umbra/push', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState('off');
    } catch {
      setNote('Couldn’t turn notifications off. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (state === 'checking') return null;

  const hint: Record<string, string> = {
    unsupported: 'This browser can’t show notifications.',
    unavailable: 'Notifications aren’t available here (the page needs HTTPS).',
    'needs-install': 'To get notifications on iPhone, add this app to your Home Screen from Safari (Share, then Add to Home Screen) and open it from there.',
    blocked: 'Notifications are blocked. Allow them for this app in the phone’s Settings.',
  };

  return (
    <div className="umbra-push">
      {state === 'off' || state === 'on' ? (
        <button type="button" className="umbra-side-link" disabled={busy} aria-pressed={state === 'on'} onClick={() => void (state === 'on' ? disable() : enable())}>
          <span>Notifications</span>
          <span className={`umbra-push-state ${state === 'on' ? 'is-on' : ''}`}>{state === 'on' ? 'On' : 'Off'}</span>
        </button>
      ) : null}
      {hint[state] ? <p className="umbra-push-note">{hint[state]}</p> : null}
      {note ? <p className="umbra-push-note">{note}</p> : null}
    </div>
  );
}