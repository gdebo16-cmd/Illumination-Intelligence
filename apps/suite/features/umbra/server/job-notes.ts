// features/umbra/server/job-notes.ts - note_progress: notes a Flicker keeps for itself while it works.
//
// A Flicker's window is small, so older steps of a long job are folded into a one-line-per-step
// work log (features/umbra/server/agent.ts foldRounds). That log says WHAT it did ("read src/app.ts"), not
// what it LEARNED from it ("the size is locked at 300px in lottie.tsx"), so after a fold it tends
// to go looking again. With note_progress it writes down what it found out at the moment it finds
// it. The notes are pinned: sent with every request for the rest of the job, never folded away,
// and saved with the reply (features/umbra/server/bots.ts workLogFromSteps) so the next message starts from
// them too. Writing notes as you go beats summarizing afterwards: nothing has been forgotten yet.

import type { AgentStep, ToolDef } from './types';

export const JOB_NOTE_TOOL = 'note_progress';
/** At most this many notes are kept (the oldest go first), each at most this long. */
const MAX_NOTES = 12;
const NOTE_CHARS = 240;

const tidy = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > NOTE_CHARS ? `${flat.slice(0, NOTE_CHARS)}…` : flat;
};

/** The notes in a run's steps (a run picked back up after a restart starts from these). */
export function notesFromSteps(steps: AgentStep[]): string[] {
  const all = steps.filter((s) => s.tool === JOB_NOTE_TOOL && s.status === 'done' && s.summary).map((s) => s.summary as string);
  return [...new Set(all)].slice(-MAX_NOTES);
}

/** One run's notes: the tool that adds to them, and the pinned message that shows them. */
export function makeJobNotes(initial: string[] = []) {
  const notes = initial.slice(-MAX_NOTES);

  const tool: ToolDef = {
    schema: {
      type: 'function',
      function: {
        name: JOB_NOTE_TOOL,
        description:
          'Write down something you found out or decided while working on this job, in one short sentence: the cause of a problem, ' +
          'where something lives ("the size is set in src/lottie.tsx line 12"), a decision, what is done, what is left. ' +
          'Your notes stay in front of you for the whole job, even after older steps are shortened to save room, ' +
          'so note anything you would otherwise have to look up again. Not for facts about the user (that is save_note).',
        parameters: {
          type: 'object',
          properties: { note: { type: 'string', description: 'The note, one short sentence.' } },
          required: ['note'],
        },
      },
    },
    label: () => 'Noting progress',
    run: async (args) => {
      const note = tidy(typeof args.note === 'string' ? args.note : '');
      if (!note) throw new Error('The note was empty.');
      if (notes.includes(note)) return { output: 'You already have that note.', summary: note };
      notes.push(note);
      if (notes.length > MAX_NOTES) notes.shift();
      return { output: `Noted (${notes.length} note${notes.length > 1 ? 's' : ''} so far). Carry on with the job.`, summary: note };
    },
  };

  /** The notes as a message to send at the end of each request; none while there are no notes. */
  const pinned = (): { role: 'system'; content: string }[] =>
    notes.length
      ? [{
          role: 'system',
          content:
            'Your job notes so far (what you found out and did in this job; they stay even when older steps are shortened):\n' +
            notes.map((n, i) => `${i + 1}. ${n}`).join('\n'),
        }]
      : [];

  return { tool, pinned };
}
