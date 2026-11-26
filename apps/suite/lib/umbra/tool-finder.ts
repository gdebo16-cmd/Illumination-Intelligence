// lib/umbra/tool-finder.ts — "switch on a tool when you need it".
//
// Every tool a bot has comes with a written description the model reads on every message. A small
// local model with lots of tools reads thousands of characters before it even starts, and is more
// likely to grab the wrong one. So some tools are loaded up front, and the rest wait behind one
// small tool, find_tools, whose description is just a one-line menu of them. When the bot asks
// find_tools for one, its full descriptions are sent from the next round on.
//
// Nothing is taken away: a tool that isn't switched on yet still runs if the bot calls it.

import { BOT_TOOLS, type ToolId } from '@/config/umbra';
import { toolsFor } from './tools';
import type { ToolDef } from './types';

export const FIND_TOOLS = 'find_tools';

/** About the run, for deciding what to load up front. */
export interface RunKind {
  /** A Refract repo is picked in the chat, so this chat is about working on that repo. */
  workshop: boolean;
}

/**
 * Should this tool be loaded at the start of every message (true), or wait until the bot asks
 * find_tools for it (false)? Only asked for local models; cloud models get everything up front.
 */
export function loadUpFront(id: ToolId, run: RunKind): boolean {
  // TODO(human): decide which tools a local bot gets right away.
  return true;
}

type ChatLike = { tool_calls?: { function: { name: string; arguments?: unknown } }[] };

export function makeToolMenu(toolIds: ToolId[], run: RunKind & { cloud: boolean }) {
  const later = run.cloud ? [] : toolIds.filter((id) => !loadUpFront(id, run));
  const namesOf = (id: ToolId) => [...toolsFor([id]).keys()];
  /** The tool names whose descriptions are sent to the model. */
  const shown = new Set<string>(toolIds.filter((id) => !later.includes(id)).flatMap(namesOf));
  const switchedOn = new Set<ToolId>();

  // Accepts a tool's group id ("refract") or one of its tool names ("refract_read").
  const groupOf = (asked: string): ToolId | undefined =>
    later.find((id) => id === asked || namesOf(id).includes(asked));

  /** Switch these on. Returns the groups that were newly switched on. */
  const switchOn = (asked: string[]): ToolId[] => {
    const added: ToolId[] = [];
    for (const word of asked) {
      const id = groupOf(word.trim());
      if (!id || switchedOn.has(id)) continue;
      switchedOn.add(id);
      added.push(id);
      for (const name of namesOf(id)) shown.add(name);
    }
    return added;
  };

  const argsList = (args: unknown): string[] => {
    const value = (typeof args === 'string' ? safeParse(args) : args) as Record<string, unknown> | null;
    const tools = value?.tools;
    if (Array.isArray(tools)) return tools.map(String);
    if (typeof tools === 'string') return tools.split(/[,\s]+/).filter(Boolean);
    return [];
  };

  const nameOf = (id: ToolId) => BOT_TOOLS.find((t) => t.id === id)?.name ?? id;

  const finder: ToolDef | null = later.length
    ? {
        schema: {
          type: 'function',
          function: {
            name: FIND_TOOLS,
            description:
              'Switch on more of your tools. These are yours, but not loaded yet to keep you quick:\n' +
              later.map((id) => `- ${id}: ${BOT_TOOLS.find((t) => t.id === id)?.description ?? ''}`).join('\n') +
              '\nAsk for the ones this job needs (several at once is fine). You can use them right after.',
            parameters: {
              type: 'object',
              properties: {
                tools: { type: 'array', items: { type: 'string', enum: later }, description: 'Which tools to switch on.' },
              },
              required: ['tools'],
            },
          },
        },
        label: (args) => {
          const asked = argsList(args);
          return asked.length ? `Getting tools: ${asked.join(', ')}` : 'Getting tools';
        },
        run: async (args) => {
          const added = switchOn(argsList(args));
          const ready = [...switchedOn];
          if (!added.length && !ready.length) {
            return {
              output: `None of those are tools you can switch on. Choose from: ${later.join(', ')}.`,
              summary: 'No matching tools',
            };
          }
          const names = ready.flatMap(namesOf);
          return {
            output: `Switched on. You can now use: ${names.join(', ')}. Go ahead and use them for the job.`,
            summary: added.length ? `Switched on ${added.map(nameOf).join(', ')}` : 'Already switched on',
          };
        },
      }
    : null;
  if (finder) shown.add(FIND_TOOLS);

  /** A run picked back up after a restart: switch on whatever it had found before. */
  const replay = (messages: ChatLike[]) => {
    for (const m of messages) {
      for (const call of m.tool_calls ?? []) {
        if (call.function.name === FIND_TOOLS) switchOn(argsList(call.function.arguments));
      }
    }
  };

  return { shown, finder, replay };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
