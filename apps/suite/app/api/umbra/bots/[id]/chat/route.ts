// POST /api/umbra/bots/<id>/chat — send the bot a message: { message: string }
// With photos (only for a bot whose model can see images) it is a form instead: "message", plus
// one "image" file per photo.
//
// The answer arrives as a stream, one JSON object per line, as things happen:
//   { "type": "sent",  "message": … }   your message, saved
//   { "type": "step",  "step": … }      a tool started or finished (may repeat)
//   { "type": "reply", "message": … }   the bot's answer, saved, with its steps
//   { "type": "error", "error": "…" }   something went wrong
//
// The work itself is a background run (lib/umbra/runs.ts): it keeps going and is saved even if the
// page goes away mid-reply. GET /api/umbra/bots/<id>/run shows its steps to a page that comes back.
// While a run is going, another message to the same Flicker is queued (202 { queued }) and starts
// when the current reply is done, instead of a second, colliding loop. { queue: true } always queues.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/lib/user';
import { USERS } from '@/lib/profiles';
import { getBot } from '@/lib/umbra/bots';
import { chatBusy, drainQueue, enqueueChat, startChatTurn } from '@/lib/umbra/runs';
import { clearWorkError } from '@/lib/umbra/busy';
import { canSeeImages } from '@/config/models';
import { chatKey, PhotoError, preparePhotos, savePhotos, uploadedPhotos } from '@/lib/chat-images';
import { getThread, NEW_THREAD_TITLE, renameThread } from '@/lib/umbra/threads';

const MAX_MESSAGE = 4000;

/** A GitHub repo the user picked in the Flicker chat dropdown. */
function readSelectedRepo(raw: unknown): { name: string; url: string } | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return null;
    if (text.startsWith("{")) {
      try {
        value = JSON.parse(text);
      } catch {
        return null;
      }
    } else {
      value = { url: text };
    }
  }
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  const urlRaw = typeof rec.url === "string" ? rec.url.trim() : "";
  let parsed: URL;
  try {
    parsed = new URL(urlRaw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repoName = parts[1].replace(/\.git$/i, "");
  const nameRaw = typeof rec.name === "string" ? rec.name.trim() : "";
  const name = nameRaw || repoName;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(name)) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(owner)) return null;
  return { name, url: `https://github.com/${owner}/${repoName}.git` };
}


export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // 1. Who is asking, and is it their bot?
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const bot = getBot(userId, (await params).id);
  if (!bot) return NextResponse.json({ error: 'Flicker not found.' }, { status: 404 });

  // 2. What did they say? JSON, or a form when photos are attached.
  let body: { message?: unknown; repo?: unknown; queue?: unknown; workspace?: unknown; thread?: unknown } = {};
  let uploads: File[] = [];
  try {
    if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
      const form = await req.formData();
      body = { message: form.get('message'), repo: form.get('repo'), queue: form.get('queue'), workspace: form.get('workspace'), thread: form.get('thread') };
      uploads = uploadedPhotos(form);
    } else {
      body = await req.json();
    }
  } catch {}
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  // A photo can be sent on its own; otherwise there has to be something written.
  if (!message && uploads.length === 0) return NextResponse.json({ error: 'Type a message first.' }, { status: 400 });
  if (message.length > MAX_MESSAGE) {
    return NextResponse.json({ error: `Keep messages under ${MAX_MESSAGE} characters.` }, { status: 400 });
  }
  // A message can be sent in one of the Flicker's threads (lib/umbra/threads.ts); none means its main chat.
  const threadId = typeof body.thread === 'string' && body.thread ? body.thread : undefined;
  const thread = threadId ? getThread(userId, bot.id, threadId) : null;
  if (threadId && !thread) return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });
  // A new thread is named after its first message, the way Lumen named its chats.
  if (thread && thread.title === NEW_THREAD_TITLE && message) {
    renameThread(userId, bot.id, thread.id, message.length > 30 ? `${message.slice(0, 30)}...` : message);
  }
  const canSee = canSeeImages(bot.model);
  // The photo button is hidden for bots that can't see, so this is only a safety net.
  if (uploads.length > 0 && !canSee) {
    return NextResponse.json({ error: `${bot.name}’s model can’t see photos. Pick one that can in its settings.` }, { status: 400 });
  }
  let photos: Buffer[];
  try {
    photos = await preparePhotos(uploads);
  } catch (err) {
    if (err instanceof PhotoError) return NextResponse.json({ error: err.message }, { status: 400 });
    throw err;
  }

  const repo = bot.tools.includes('refract') ? readSelectedRepo(body.repo) : null;
  const workspace = typeof body.workspace === 'string' ? body.workspace.trim() : '';
  const wantsQueue = body.queue === true || body.queue === 'true' || body.queue === '1';

  // One reply at a time: if this Flicker is still working (on your last message, or on a job another
  // Flicker handed it), the message waits its turn and starts when that's done.
  if (wantsQueue || chatBusy(bot.id)) {
    const queued = enqueueChat({ userId, bot, message, repo: repo ?? undefined, workspace: workspace || undefined, images: savePhotos(userId, chatKey.umbra(bot.id, threadId), photos), threadId });
    drainQueue(bot.id); // starts it now if the Flicker is free after all
    return NextResponse.json({ queued }, { status: 202 });
  }

  // 3. What the model reads (lib/umbra/runs.ts startChatTurn): the bot's character sheet, what it
  // remembers (lib/chat-memory.ts), the newest messages word for word, and the new message.
  // 4. Start the work in the background, then stream each event to the page as it happens.
  // If you leave the app, the phone drops this stream. The run doesn't depend on it: it keeps going
  // and is saved, and the chat page picks it up (with its steps so far) when you come back.
  const encoder = new TextEncoder();
  let gone = false;
  let push: (event: object) => void = () => {};
  const turn = await startChatTurn({
    userId,
    bot,
    message,
    images: savePhotos(userId, chatKey.umbra(bot.id, threadId), photos),
    threadId,
    repo: repo ?? undefined,
    workspace: workspace || undefined,
    onStep: (step) => push({ type: 'step', step }),
  });
  if ('queued' in turn) return NextResponse.json({ queued: turn.queued, sent: turn.sent }, { status: 202 });
  const started = turn;
  const sent = turn.sent;

  const stream = new ReadableStream({
    async start(controller) {
      push = (event: object) => {
        if (gone) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          gone = true;
        }
      };
      push({ type: 'sent', message: sent, runId: started.runId });
      const outcome = await started.done;
      if (outcome.status === 'done') push({ type: 'reply', message: outcome.message });
      else {
        push({ type: 'error', error: outcome.error ?? 'Something went wrong.' });
        // Shown live, so it isn't shown again on the next visit.
        if (!gone) clearWorkError(`bot:${bot.id}`);
      }
      if (!gone) {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      gone = true;
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache, no-transform' },
  });
}
