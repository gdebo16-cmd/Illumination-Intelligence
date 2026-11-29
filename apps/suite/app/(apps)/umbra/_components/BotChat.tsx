'use client';

// /umbra/<id> — chatting with one bot. Tool steps appear live while the bot works.
// /umbra/<id>?thread=<thread id> is one of its other conversations (lib/umbra/threads.ts); the side
// panel lists them. Without a thread it is the Flicker's main, ongoing chat.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { BOT_MODELS, flameColor } from '@/config/umbra';
import { DocumentPanel, ReplyContent, type OpenDocument } from '@/components/documents';
import QueueNotice from '@/components/QueueNotice';
import AppLauncher from '@/components/AppLauncher';
import { useBarHeight } from '@/hooks/use-bar-height';
import { canSeeImages } from '@/config/models';
import { MessagePhotos, PhotoButton, PhotoTray, releasePhotos, usePhotos } from '@/components/PhotoAttach';
import Flame from './Flame';
import CoderPanel from './CoderPanel';
import { useUmbraMode, useUmbraSidebar } from './UmbraShell';
import { Steps } from './Steps';
import { useStickToLatest } from './useStickToLatest';
import type { AgentStep, Bot, BotMessage } from './types';

type HubRepo = {
  name: string;
  fullName: string;
  url: string;
  htmlUrl: string;
  private: boolean;
  fork: boolean;
  inRefract: boolean;
  workspace: string | null;
};

const repoStorageKey = (id: string) => `umbra-workshop-repo:${id}`;

/** One of a Flicker's conversations besides its main chat. (Mirrors lib/umbra/threads.ts.) */
type Thread = { id: string; title: string; updatedAt: string };

export default function BotChat({ botId, threadId = null }: { botId: string; threadId?: string | null }) {
  const router = useRouter();
  // Added to the chat addresses when this page shows a thread instead of the main chat.
  const threadQuery = threadId ? `?thread=${encodeURIComponent(threadId)}` : '';
  const [threads, setThreads] = useState<Thread[]>([]);
  // Is this the profile's primary Flicker (lib/umbra/primary.ts)? It gets a quick model switch.
  const [isPrimary, setIsPrimary] = useState(false);
  const [bot, setBot] = useState<Bot | null>(null);
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([]);
  const [error, setError] = useState('');
  // A document from a reply, open in the side panel.
  const [openDoc, setOpenDoc] = useState<OpenDocument | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // A reply is on its way on the server but this page isn't streaming it (you left the app mid-reply).
  const [waiting, setWaiting] = useState(false);
  const streaming = useRef(false);
  useBarHeight(barRef, listRef, Boolean(bot));
  // Photos can only be added when this bot's model can see images.
  const canSee = bot ? canSeeImages(bot.model) : false;
  const { photos, problem, add: addPhotos, remove: removePhoto, take: takePhotos, onPaste } = usePhotos(canSee);
  const usesWorkshop = Boolean(bot?.tools.includes('refract'));
  const [repos, setRepos] = useState<HubRepo[]>([]);
  const [repoUrl, setRepoUrl] = useState('');
  const [repoNote, setRepoNote] = useState<string | null>(null);

  // Load the bot and its chat.
  useEffect(() => {
    Promise.all([fetch(`/api/umbra/bots/${botId}`), fetch(`/api/umbra/bots/${botId}/messages${threadQuery}`)])
      .then(async ([botRes, msgRes]) => {
        if (!botRes.ok) throw new Error((await botRes.json()).error ?? 'Could not load this Flicker.');
        setBot(await botRes.json());
        if (msgRes.ok) {
          setMessages(await msgRes.json());
          readWork(msgRes);
        }
      })
      .catch((err: Error) => setError(err.message));
    // Whether it is the primary Flicker.
    fetch('/api/umbra/primary', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { botId: null }))
      .then((data: { botId?: string | null }) => setIsPrimary(data.botId === botId))
      .catch(() => {});
  }, [botId, threadQuery]);

  // Its other conversations, for the side panel. Read again when this one gets its first messages
  // and when a reply finishes, because a new conversation is named after the first thing you say in it.
  const started = messages.length > 0;
  useEffect(() => {
    fetch(`/api/umbra/bots/${botId}/threads`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : []))
      .then((found: Thread[]) => setThreads(Array.isArray(found) ? found : []))
      .catch(() => {});
  }, [botId, threadId, started, thinking]);

  // A push opens /umbra/<id>#continue or #approval-<id>. Scroll that control into view once the chat is on screen.
  useEffect(() => {
    const show = () => {
      const hash = window.location.hash.replace(/^#/, '');
      if (!hash) return;
      const el = (hash === 'continue' ? document.getElementById('umbra-continue') : document.getElementById(hash))
        || (hash.startsWith('approval') ? document.querySelector<HTMLElement>('.umbra-approval.is-pending') : null);
      if (!el) return;
      el.classList.add('umbra-attention');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    const t = window.setTimeout(show, 80);
    window.addEventListener('hashchange', show);
    return () => { window.clearTimeout(t); window.removeEventListener('hashchange', show); };
  }, [messages, thinking, botId]);

  useEffect(() => {
    if (!usesWorkshop) return;
    const saved = (typeof localStorage !== 'undefined' && localStorage.getItem(repoStorageKey(botId))) || '';
    fetch('/api/umbra/github-repos', { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : "Couldn't load your GitHub repos.");
        const list: HubRepo[] = Array.isArray(data?.repos) ? data.repos : [];
        setRepos(list);
        const still = list.some((r) => r.htmlUrl === saved || r.url === saved);
        setRepoUrl(still ? saved : '');
        if (saved && !still) localStorage.removeItem(repoStorageKey(botId));
        setRepoNote(null);
      })
      .catch((err: Error) => {
        setRepos([]);
        setRepoNote(err.message || "Couldn't load your GitHub repos.");
      });
  }, [usesWorkshop, botId]);

  // Keep the newest message in view.
  // Coming back to the app: reload the saved chat, and keep checking while a reply is still coming.
  function readWork(res: Response) {
    const missed = res.headers.get('X-Umbra-Error');
    if (missed) setError(decodeURIComponent(missed));
    const busy = res.headers.get('X-Umbra-Busy') === '1';
    setWaiting(busy);
    setThinking(busy);
  }
  async function syncChat() {
    if (streaming.current) return;
    const res = await fetch(`/api/umbra/bots/${botId}/messages${threadQuery}`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok || streaming.current) return;
    setMessages(await res.json());
    readWork(res);
    // Still working in the background: show its steps so far (lib/umbra/runs.ts).
    if (res.headers.get('X-Umbra-Busy') === '1') void syncRun();
    else setLiveSteps([]);
  }
  async function syncRun() {
    const res = await fetch(`/api/umbra/bots/${botId}/run`, { cache: 'no-store' }).catch(() => null);
    if (!res?.ok || streaming.current) return;
    const data = await res.json().catch(() => null);
    const run = data?.run as { status?: string; steps?: AgentStep[]; threadId?: string | null } | null;
    // The Flicker works on one thing at a time: only show its steps in the conversation they belong to.
    const here = (run?.threadId ?? null) === threadId;
    setLiveSteps(here && run?.status === 'working' && Array.isArray(run.steps) ? run.steps : []);
  }
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible') void syncChat();
    };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('pageshow', onShow);
    return () => {
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('pageshow', onShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void syncChat(), 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, botId]);

  const { away, jumpToLatest } = useStickToLatest(listRef, [messages, thinking, liveSteps]);

  // A step started (new) or finished (replace the running version).
  const applyStep = (step: AgentStep) =>
    setLiveSteps((list) => (list.some((s) => s.id === step.id) ? list.map((s) => (s.id === step.id ? step : s)) : [...list, step]));

  // The box grows with what you type (up to about six lines), then scrolls.
  useEffect(() => {
    const box = inputRef.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight + box.offsetHeight - box.clientHeight, 160)}px`;
  }, [input]);

  // Enter adds a new line. Ctrl+Enter (Cmd+Enter on a Mac) sends, like the send button.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      barRef.current?.requestSubmit();
    }
  };

  const pickRepo = (value: string) => {
    setRepoUrl(value);
    setError(''); // an error from work on the last repo doesn't belong to this one
    if (value) localStorage.setItem(repoStorageKey(botId), value);
    else localStorage.removeItem(repoStorageKey(botId));
  };

  const selectedRepo = repos.find((r) => r.htmlUrl === repoUrl || r.url === repoUrl);
  const repoPayload = selectedRepo
    ? { name: selectedRepo.workspace || selectedRepo.name, url: selectedRepo.url }
    : undefined;

  // Sent while the Flicker is working: it waits its turn on the server and starts when the current
  // reply is done (lib/umbra/runs.ts). Shown as "Queued" until then.
  const queueMessage = async (text: string, sending: ReturnType<typeof takePhotos>) => {
    const draft: BotMessage = { id: `draft-${Date.now()}`, role: 'user', content: text, createdAt: new Date().toISOString(), queued: true };
    if (sending.length) draft.images = sending.map((p) => p.preview);
    setMessages((m) => [...m, draft]);
    try {
      let res: Response;
      if (sending.length) {
        const form = new FormData();
        form.append('message', text);
        if (threadId) form.append('thread', threadId);
        form.append('queue', '1');
        if (repoPayload) form.append('repo', JSON.stringify(repoPayload));
        for (const photo of sending) form.append('image', photo.file);
        res = await fetch(`/api/umbra/bots/${botId}/chat`, { method: 'POST', body: form });
      } else {
        res = await fetch(`/api/umbra/bots/${botId}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, repo: repoPayload, queue: true, thread: threadId ?? undefined }),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.queued) {
        setMessages((m) => m.filter((x) => x.id !== draft.id));
        setInput(text);
        throw new Error(data?.error ?? 'The message could not be sent.');
      }
      setError('');
      setMessages((m) => m.map((x) => (x.id === draft.id ? { ...draft, id: `queued-${data.queued.id}` } : x)));
      // Keep checking: the queued message's reply comes from a run this page isn't streaming.
      setWaiting(true);
    } catch (err) {
      setError((err as Error).message || 'The message could not be sent.');
    }
  };

  const post = async (text: string, sending: ReturnType<typeof takePhotos> = []) => {
    setError('');
    setLiveSteps([]);
    setThinking(true);
    streaming.current = true;
    let dropped = false;
    // Show your message straight away (photos as local previews); the server's saved copy replaces it.
    const draft: BotMessage = { id: `draft-${Date.now()}`, role: 'user', content: text, createdAt: new Date().toISOString() };
    if (sending.length) draft.images = sending.map((p) => p.preview);
    setMessages((m) => [...m, draft]);

    try {
      let res: Response;
      if (sending.length) {
        // Photos go as a form, the way a browser uploads attachments.
        const form = new FormData();
        form.append('message', text);
        if (threadId) form.append('thread', threadId);
        if (repoPayload) form.append('repo', JSON.stringify(repoPayload));
        for (const photo of sending) form.append('image', photo.file);
        res = await fetch(`/api/umbra/bots/${botId}/chat`, { method: 'POST', body: form });
      } else {
        res = await fetch(`/api/umbra/bots/${botId}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, repo: repoPayload, thread: threadId ?? undefined }),
        });
      }
      if (res.status === 202) {
        // It turned out to be busy (another device, or a job handed over): the message waits its turn.
        const data = await res.json().catch(() => ({}));
        setMessages((m) => m.map((x) => (x.id === draft.id ? { ...draft, id: `queued-${data?.queued?.id ?? draft.id}`, queued: true } : x)));
        dropped = true; // keep checking until its reply is in
        return;
      }
      if (!res.ok || !res.body) {
        const problem = (await res.json().catch(() => ({}))).error ?? 'The Flicker could not reply.';
        // Not sent: take the draft back out, keep the text.
        setMessages((m) => m.filter((x) => x.id !== draft.id));
        setInput(text);
        throw new Error(problem);
      }

      // Read the stream line by line: each line is one event.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          const event = JSON.parse(line);
          if (event.type === 'sent') {
            setError('');
            setMessages((m) => m.map((x) => (x.id === draft.id ? event.message : x)));
            releasePhotos(sending); // the saved copies are shown now
          }
          else if (event.type === 'step') applyStep(event.step);
          else if (event.type === 'reply') setMessages((m) => [...m, event.message]);
          else if (event.type === 'error') setError(event.error);
        }
      }
    } catch (err) {
      // A TypeError here means the connection dropped (you left the app). The reply is still being
      // made on the server, so wait for it instead of showing an error.
      if (err instanceof TypeError) dropped = true;
      else setError((err as Error).message || 'The Flicker could not reply.');
    } finally {
      streaming.current = false;
      setLiveSteps([]);
      if (!dropped) setThinking(false);
      // Also picks up a message queued meanwhile, which starts as soon as this reply is done.
      void syncChat();
    }
  };

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    // A photo can go on its own; otherwise there has to be something written.
    if (!text && photos.length === 0) return;
    if (thinking) {
      const queuedPhotos = takePhotos();
      setInput('');
      void queueMessage(text, queuedPhotos);
      return;
    }
    const sending = takePhotos();
    setInput('');
    await post(text, sending);
  };

  const sendContinue = () => {
    if (thinking) return;
    void post('continue');
  };

  const clearChat = async () => {
    const ask = threadId ? `Clear every message in this conversation with ${bot?.name}?` : `Clear your whole chat with ${bot?.name}? The Flicker itself stays.`;
    if (!bot || !window.confirm(ask)) return;
    const res = await fetch(`/api/umbra/bots/${botId}/messages${threadQuery}`, { method: 'DELETE' });
    if (res.ok) {
      setMessages([]);
      setError('');
    } else setError((await res.json().catch(() => ({}))).error ?? 'Could not clear the chat.');
  };

  // ---- conversations (threads) ----
  const thread = threadId ? threads.find((t) => t.id === threadId) ?? null : null;
  const threadPath = (id: string | null) => (id ? `/umbra/${botId}?thread=${encodeURIComponent(id)}` : `/umbra/${botId}`);
  const newThread = async () => {
    const res = await fetch(`/api/umbra/bots/${botId}/threads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const made = await res.json().catch(() => null);
    if (res.ok && made?.id) router.push(threadPath(made.id));
    else setError(made?.error ?? 'Could not start a new conversation.');
  };
  const renameThread = async () => {
    if (!thread) return;
    const title = window.prompt('Name this conversation', thread.title);
    if (!title?.trim()) return;
    const res = await fetch(`/api/umbra/bots/${botId}/threads/${thread.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
    const saved = await res.json().catch(() => null);
    if (res.ok && saved?.id) setThreads((all) => all.map((t) => (t.id === saved.id ? { ...t, title: saved.title } : t)));
    else setError(saved?.error ?? 'Could not rename the conversation.');
  };
  const deleteThread = async () => {
    if (!thread || !window.confirm(`Delete "${thread.title}" and its messages? This can't be undone.`)) return;
    const res = await fetch(`/api/umbra/bots/${botId}/threads/${thread.id}`, { method: 'DELETE' });
    if (res.ok) router.push(threadPath(null));
    else setError((await res.json().catch(() => ({}))).error ?? 'Could not delete the conversation.');
  };
  // The primary Flicker's quick model switch: saves the Flicker with only its model changed.
  const changeModel = async (model: string) => {
    if (!bot || model === bot.model) return;
    const res = await fetch(`/api/umbra/bots/${botId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: bot.name, flame: bot.flame, personality: bot.personality, purpose: bot.purpose, model, tools: bot.tools,
        codeFolder: bot.codeFolder, codeAutoWrite: bot.codeAutoWrite, think: bot.think, mode: bot.mode,
      }),
    });
    const saved = await res.json().catch(() => null);
    if (res.ok && saved?.id) setBot(saved);
    else setError(saved?.error ?? 'Could not change the model.');
  };

  // A Code tutor project goes back to its projects; it has no tasks or Flicker settings.
  const tutor = bot?.kind === 'tutor';
  const home = tutor ? '/umbra/tutor' : '/umbra';

  // Tasks, Edit, Artifacts and Clear live in the side panel.
  // Opening a Flicker puts the Helper/Coder switch on its side.
  const [, setSide] = useUmbraMode();
  const botSide = bot?.mode;
  useEffect(() => {
    if (botSide) setSide(botSide);
  }, [botSide, setSide]);

  useUmbraSidebar(bot && (tutor ? {
    title: `${bot.name} · Code tutor`,
    items: [
      { label: 'Projects', href: '/umbra/tutor' },
      { label: 'Clear', onClick: clearChat, disabled: messages.length === 0 },
    ],
  } : {
    title: bot.name,
    items: [
      { label: 'Tasks', href: `/umbra/${bot.id}/tasks` },
      { label: 'Edit', href: `/umbra/${bot.id}/edit` },
      { label: 'Artifacts', href: `/umbra/artifacts?source=${bot.id}` },
      { label: threadId ? 'Clear this conversation' : 'Clear', onClick: clearChat, disabled: messages.length === 0 },
      // Its conversations: the main chat, then the others, the one used most recently first.
      { label: '+ New conversation', onClick: () => void newThread() },
      ...(thread ? [
        { label: 'Rename this conversation', onClick: () => void renameThread() },
        { label: 'Delete this conversation', onClick: () => void deleteThread() },
      ] : []),
      { label: 'Main chat', href: threadPath(null), disabled: !threadId },
      ...threads.map((t) => ({ label: t.title, href: threadPath(t.id), disabled: t.id === threadId })),
    ],
  }));

  if (!bot) {
    return (
      <main className="umbra">
        <div className="umbra-page">
          <Link href="/umbra" className="umbra-back">← Your Flickers</Link>
          {error ? <p className="umbra-error" role="alert">{error}</p> : <p className="umbra-muted">Waking your Flicker…</p>}
        </div>
      </main>
    );
  }

  return (
    <main className="umbra umbra-chat" style={{ '--bot-color': flameColor(bot.flame) } as React.CSSProperties}>
      <QueueNotice active={thinking} />
      {/* Who you're talking to */}
      <div className="umbra-chat-bar">
        <Link href={home} className="umbra-back" aria-label={tutor ? 'Your projects' : 'Your Flickers'}>←</Link>
        <Flame flame={bot.flame} size={40} mood={thinking ? 'working' : 'idle'} />
        <div className="umbra-chat-who">
          <span className="umbra-chat-name">{bot.name}</span>
          {tutor
            ? <span className="umbra-chat-purpose">Code tutor · reads only, changes nothing</span>
            : thread
              ? <span className="umbra-chat-purpose">{thread.title}</span>
              : bot.purpose && <span className="umbra-chat-purpose">{bot.purpose}</span>}
        </div>
      </div>
      {isPrimary && !tutor && bot.mode === 'helper' && (
        <div className="umbra-repo-bar">
          <label>
            <span className="umbra-repo-label">Model</span>
            <select className="umbra-repo-select" value={bot.model} onChange={(e) => void changeModel(e.target.value)} aria-label="Model">
              {BOT_MODELS.map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {!tutor && bot.mode === 'coder' && <CoderPanel botId={bot.id} />}
      {usesWorkshop && (
        <div className="umbra-repo-bar">
          <label>
            <span className="umbra-repo-label">Repo</span>
            <select
              className="umbra-repo-select"
              value={repoUrl}
              onChange={(e) => pickRepo(e.target.value)}
              aria-label="GitHub repo for this Flicker to work on in Refract"
            >
              <option value="">Choose a repo</option>
              {repos.map((repo) => (
                <option key={repo.url} value={repo.htmlUrl || repo.url}>
                  {repo.fullName || repo.name}
                  {repo.inRefract ? ' (in Refract)' : ''}
                  {repo.private ? ' (private)' : ''}
                </option>
              ))}
            </select>
          </label>
          {repoNote && <p className="umbra-repo-note">{repoNote}</p>}
        </div>
      )}

      {/* The conversation */}
      <div ref={listRef} className="umbra-messages">
        {messages.length === 0 && !thinking && (
          <div className="umbra-hello">
            <Flame flame={bot.flame} size={120} />
            <p>
              {tutor
                ? 'Ask about one piece at a time, like “What does lib/umbra/tutor.ts do?” or “Explain what the last change did.”'
                : `Say hi to ${bot.name}.`}
            </p>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={m.id} className={`umbra-message ${m.role}${m.queued ? ' queued' : ''}`}>
            {m.role === 'assistant'}
            {m.queued && <span className="umbra-queued-label">Queued: starts when {bot.name} is free</span>}
            <div className="umbra-bubble">
              {m.role === 'assistant' ? (
                <>
                  {m.steps && <Steps steps={m.steps} flame={bot.flame} />}
                  <ReplyContent content={m.content} onOpen={setOpenDoc} />
                </>
              ) : (
                <>
                  <MessagePhotos images={m.images} withText={Boolean(m.content)} />
                  {m.content}
                </>
              )}
            </div>
            {m.role === 'assistant' && m.continueReason && i === messages.length - 1 && !thinking && (
              <div className="umbra-continue-row">
                <p className="umbra-continue-note">{m.continueReason}</p>
                <button type="button" id="umbra-continue" className="umbra-continue" onClick={sendContinue}>Continue</button>
              </div>
            )}
          </div>
        ))}
        {thinking && (
          <div className="umbra-message assistant">        
            <div className="umbra-bubble">
              <Steps steps={liveSteps} live flame={bot.flame} />
            </div>
          </div>
        )}
        {error && <p className="umbra-error" role="alert">{error}</p>}
        <div ref={endRef} />
      </div>
      {away && (
        <button type="button" className="umbra-jump-latest" onClick={() => jumpToLatest()} aria-label="Jump to latest">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M5 12l7 7 7-7" /></svg>
        </button>
      )}

      {/* Your message */}
      <form ref={barRef} className="umbra-input" onSubmit={send}>
        <PhotoTray photos={photos} problem={problem} onRemove={removePhoto} />
        <AppLauncher placement="up" />
        <span className={`umbra-field ${canSee ? 'has-photo-button' : ''}`}>
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`Message ${bot.name}…`}
            aria-label={`Message ${bot.name}`}
            enterKeyHint="enter"
            autoComplete="off"
            onFocus={() => jumpToLatest(true)}
            onKeyDown={handleKeyDown}
            onPaste={onPaste}
            maxLength={4000}
          />
          {/* Only for bots whose model can see images */}
          {canSee && <PhotoButton onPick={addPhotos} />}
          <button type="submit" className="umbra-send" aria-label="Send" disabled={!input.trim() && photos.length === 0}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        </span>
      </form>
      {openDoc && <DocumentPanel {...openDoc} onClose={() => setOpenDoc(null)} />}
    </main>
  );
}
