// POST /api/umbra/teams/<id>/chat — give the team a message: { message: string }
//
// Streams one JSON object per line, like a bot chat:
//   { "type": "sent",  "message": … }   your message, saved
//   { "type": "step",  "step": … }      the leader (or a teammate under it) did something (may repeat)
//   { "type": "reply", "message": … }   the leader's final answer, saved, with every step
//   { "type": "error", "error": "…" }

import { NextResponse } from 'next/server';
import { endWork, startWork, workFailed } from '@/lib/umbra/busy';
import { USERS } from '@/lib/profiles';
import { addTeamMessage, leaderPromptChars, runTeam } from '@/lib/umbra/teams';
import { botHistoryBudget, numCtxFor } from '@/lib/umbra/agent';
import { rememberFromChat } from '@/lib/umbra/remember';
import { chatContext, fitHistory, maintainChat, recall, teamChat, teamChatKey } from '@/lib/chat-memory';
import { ownedTeam } from '../../owned';

const MAX_MESSAGE = 4000;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const found = await ownedTeam(params);
  if ('error' in found) return found.error;
  const { userId, team } = found;

  const body = (await req.json().catch(() => ({}))) as { message?: unknown };
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) return NextResponse.json({ error: 'Type a message first.' }, { status: 400 });
  if (message.length > MAX_MESSAGE) {
    return NextResponse.json({ error: `Keep messages under ${MAX_MESSAGE} characters.` }, { status: 400 });
  }

  // What the leader reads, like a Flicker's own chat (lib/chat-memory.ts): a summary of the chat's
  // older part, past exchanges that match, and the newest messages word for word. (What the
  // leader knows about you is added in runTeam, when its Memory is on.)
  const userName = USERS[userId];
  const leader = team.leader;
  const chat = teamChat(userId, team.id);
  const { summary, history: all } = chatContext(chat);
  const budget = botHistoryBudget(leader.tools, leaderPromptChars(team, userName), leader.think, { model: leader.model });
  const recent = fitHistory(all, Math.max(2000, budget - message.length));
  const remembered = await recall(chat, { summary, recent, message, facts: false });
  const history = recent.map((m) => ({ role: m.role, content: m.content }));
  const sent = addTeamMessage(team.id, 'user', message);

  const encoder = new TextEncoder();
  // If you leave the app, the phone drops this stream. The reply keeps going and is saved anyway;
  // the chat page picks it up when you come back.
  const workKey = `team:${team.id}`;
  let gone = false;
  startWork(workKey);
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: object) => {
        if ((event as { type?: string }).type === 'error') workFailed(workKey, (event as { error: string }).error);
        if (gone) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          gone = true;
        }
      };
      send({ type: 'sent', message: sent });
      try {
        const result = await runTeam({
          userId,
          userName,
          team,
          history,
          message,
          remembered,
          onStep: (step) => send({ type: 'step', step }),
        });
        send({ type: 'reply', message: addTeamMessage(team.id, 'assistant', result.reply, result.steps) });
        // In the background: keep the exchange for recall, fold old messages into the summary, and
        // (with the leader's Memory on) pick up facts about you.
        maintainChat(chat, result.model, numCtxFor(leader.tools, result.model), budget);
        rememberFromChat(userId, leader, { cursorKey: teamChatKey(team.id), table: 'UmbraTeamMessage', column: 'team_id', id: team.id }, result.model);
      } catch (err) {
        console.error('Umbra team chat error:', err);
        const text = (err as Error).message ?? '';
        send({
          type: 'error',
          error: /fetch failed|ECONNREFUSED/i.test(text)
            ? 'Ollama isn’t running, so the team can’t think right now.'
            : /not found/i.test(text)
              ? 'One of the team’s models isn’t installed. Check each Flicker’s settings.'
              : text || 'Something went wrong.',
        });
      } finally {
        endWork(workKey);
        if (!gone) {
          try {
            controller.close();
          } catch {
            // already closed
          }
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
