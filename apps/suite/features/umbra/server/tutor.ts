// features/umbra/server/tutor.ts — the Code tutor: a teacher for one project's code, not a fixer.
//
// Each project you study (/umbra/tutor) is a bot of kind 'tutor' (features/umbra/server/bots.ts), so it gets
// Umbra's whole chat for free: live steps, a saved thread per project, picking up after you leave.
// What makes it a tutor is here: its tools only look (nothing is ever changed or run), and its
// instructions are about teaching.
//
// Its tools:
//   list_folder, read_file, search_code  the Code helper's reading tools (features/umbra/server/code.ts),
//                                         inside the project's folder only
//   recent_changes                        what recent commits changed (git log / git show), and
//                                         changes not committed yet: what Claude Code just did
//   project_notes                         the project's notes file (AGENTS.md, CLAUDE.md, README.md…)
//   log_learning                          the learning log: what you understand, what's still fuzzy
//                                         (the only thing the tutor writes, and only in the app's database)

import 'server-only';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import db from '@/core/db/db';
import { BOT_MODELS, isBotModel } from '@/features/umbra/config/umbra';
import { canThink } from '@/core/models/catalog';
import { CODE_READ_TOOLS, botSettings, checkCodeFolder, readText, resolveInside, shown } from './code';
import type { Bot, TutorInput } from './bots';
import type { ToolDef } from './types';

const CHANGE_CHAR_LIMIT = 14_000; // characters of a change handed to the model at once
const NOTES_CHAR_LIMIT = 12_000;
const LOG_COUNT = 12;
/** Notes files looked for, in this order, when a project doesn't name one. */
const NOTES_FILES = ['AGENTS.md', 'CLAUDE.md', 'README.md'];

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const params = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const clip = (text: string, max: number, more: string) => (text.length > max ? `${text.slice(0, max)}\n…(${more})` : text);

// ------------------------------------------------------------------ the form

export const TUTOR_LIMITS = { name: 40, personality: 2000, notesFile: 200 };

/** Check and tidy what the project form sent. Returns an error message, or the cleaned-up project. */
export function validateTutor(input: Record<string, unknown>): { error: string } | { tutor: TutorInput } {
  const tutor: TutorInput = {
    name: str(input.name),
    personality: str(input.personality),
    model: str(input.model) || BOT_MODELS[0].id,
    codeFolder: str(input.codeFolder),
    notesFile: str(input.notesFile).replace(/\\/g, '/').replace(/^\/+/, ''),
    think: input.think === true,
  };
  if (!canThink(tutor.model)) tutor.think = false;
  if (!tutor.name) return { error: 'Give the project a name.' };
  if (tutor.name.length > TUTOR_LIMITS.name) return { error: `Keep the name under ${TUTOR_LIMITS.name} characters.` };
  if (tutor.personality.length > TUTOR_LIMITS.personality) return { error: 'The extra instructions are too long.' };
  if (tutor.notesFile.length > TUTOR_LIMITS.notesFile) return { error: 'The notes file path is too long.' };
  if (!isBotModel(tutor.model)) return { error: 'Pick one of the listed models.' };
  const problem = checkCodeFolder(tutor.codeFolder);
  if (problem) return { error: problem };
  if (tutor.notesFile) {
    try {
      const file = resolveInside(fs.realpathSync(/* turbopackIgnore: true */ tutor.codeFolder), tutor.notesFile);
      if (!fs.statSync(/* turbopackIgnore: true */ file).isFile()) return { error: 'The notes file should be a file, not a folder.' };
    } catch (err) {
      return { error: /ENOENT/.test((err as Error).message) ? 'That notes file isn’t in the project folder.' : (err as Error).message };
    }
  }
  return { tutor };
}

// ------------------------------------------------------------------ git (looking only)

/** Run a read-only git command in the project folder. Only the commands written in this file are ever run. */
function git(root: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      // No pager, no colors, and never ask for a password.
      ['-C', root, '--no-pager', '-c', 'color.ui=never', ...args],
      { timeout: 20_000, maxBuffer: 8_000_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (/not a git repository/i.test(stderr)) return reject(new Error('This project folder isn’t a git repository, so there’s no history of changes to show.'));
        if (/unknown revision|bad object|bad revision/i.test(stderr)) return reject(new Error('There’s no commit with that id. List the recent changes first and copy an id from there.'));
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('Git isn’t installed on this PC, so changes can’t be shown.'));
        reject(new Error(stderr.trim().split('\n')[0] || err.message));
      },
    );
  });
}

// Never show the changes in files that may hold passwords or keys.
const NO_SECRETS = [':(exclude,glob)**/.env*', ':(exclude,glob)**/*.pem', ':(exclude,glob)**/*.key'];

const recentChanges: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'recent_changes',
      description:
        'See how the project changed. With nothing filled in: the recent commits (id, date, message, how many files changed). ' +
        'With a commit id: exactly what that commit changed, line by line ("-" lines were removed, "+" lines were added). ' +
        'With uncommitted true: the changes made since the last commit (often what Claude Code just did). ' +
        'Use this when asked what changed, or why some code is the way it is.',
      parameters: params(
        {
          commit: { type: 'string', description: 'A commit id from the list, e.g. "ab1af56" (optional).' },
          path: { type: 'string', description: 'Only changes to this file or folder, relative to the project (optional).' },
          uncommitted: { type: 'boolean', description: 'true to see changes not committed yet (optional).' },
        },
        [],
      ),
    },
  },
  label: (a) =>
    a.uncommitted === true || a.uncommitted === 'true'
      ? 'Looking at changes not committed yet'
      : str(a.commit) ? `Looking at what ${str(a.commit)} changed` : 'Looking at recent changes',
  run: async (a, ctx) => {
    const { codeFolder: root } = botSettings(ctx.botId);
    // Paths stay inside the project folder, like every other tool here.
    const where = str(a.path) ? shown(root, resolveInside(root, a.path)) : '.';
    const spec = ['--', where, ...NO_SECRETS];

    if (a.uncommitted === true || a.uncommitted === 'true') {
      const status = await git(root, ['status', '--short', '--untracked-files=all', ...spec]);
      if (!status.trim()) return { output: 'There are no uncommitted changes.', summary: 'No uncommitted changes' };
      const diff = await git(root, ['diff', 'HEAD', '--relative', '--stat', '--patch', ...spec]);
      const files = status.trim().split('\n').length;
      return {
        output: clip(
          `Files changed since the last commit (M changed, A added, D deleted, ?? new and not added yet):\n${status}\n${diff}`,
          CHANGE_CHAR_LIMIT,
          'more changes; ask about one file with path',
        ),
        summary: `${files} file${files === 1 ? '' : 's'} changed since the last commit`,
      };
    }

    const commit = str(a.commit);
    if (commit) {
      if (!/^[0-9a-f]{4,40}$/i.test(commit)) throw new Error('Give a commit id from the list, like "ab1af56".');
      const out = await git(root, ['show', '--relative', '--stat', '--patch', '--date=short', '--format=Commit %h, %ad, by %an%n%n%B', commit, ...spec]);
      const subject = out.split('\n').find((l, i) => i > 1 && l.trim())?.trim() ?? commit;
      return {
        output: clip(out, CHANGE_CHAR_LIMIT, 'the change continues; ask about one file with path'),
        summary: subject.slice(0, 120),
      };
    }

    const log = await git(root, ['log', `-n${LOG_COUNT}`, '--date=short', '--format=%h  %ad  %s', '--shortstat', ...spec]);
    if (!log.trim()) return { output: 'No commits touch this part of the project yet.', summary: 'No commits' };
    const count = log.split('\n').filter((l) => /^[0-9a-f]{7,}\s/.test(l)).length;
    return { output: `Newest first:\n${log.replace(/\n\n/g, '\n')}`, summary: `${count} recent commit${count === 1 ? '' : 's'}` };
  },
};

// ------------------------------------------------------------------ the project's notes

const projectNotes: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'project_notes',
      description: 'Read the project’s own notes file (what the project is, how it is laid out, its rules). Read it at the start of a new topic to know the project before you explain it.',
      parameters: params({}, []),
    },
  },
  label: () => 'Reading the project’s notes',
  run: async (_a, ctx) => {
    const { codeFolder: root } = botSettings(ctx.botId);
    const notesFile = (db.prepare('SELECT notes_file FROM UmbraBot WHERE id = ?').get(ctx.botId) as { notes_file: string } | undefined)?.notes_file ?? '';
    const candidates = notesFile ? [notesFile] : NOTES_FILES;
    for (const name of candidates) {
      const file = resolveInside(root, name);
      if (!fs.existsSync(/* turbopackIgnore: true */ file)) continue;
      const text = readText(file);
      return {
        output: `${shown(root, file)}:\n${clip(text, NOTES_CHAR_LIMIT, 'the notes continue; read the rest with read_file')}`,
        summary: `Read ${shown(root, file)}`,
      };
    }
    return {
      output: `This project has no notes file (looked for ${candidates.join(', ')}). Find your way with list_folder instead.`,
      summary: 'No notes file',
    };
  },
};

// ------------------------------------------------------------------ the learning log
//
// What you understand in this project, and what's still fuzzy: one entry per topic. The tutor
// writes it (log_learning) and reads it before every reply (tutorPrompt), so a new session picks up
// where the last one stopped. It's kept per project and apart from the shared Memory facts, and
// you can read and forget entries on the project's settings (/umbra/tutor).

export type LearningStatus = 'understood' | 'fuzzy';
export interface LearningEntry {
  id: string;
  topic: string;
  status: LearningStatus;
  note: string;
  updatedAt: string;
}

const LEARNING_LIMITS = { topic: 80, note: 300 };
/** How many entries go into the tutor's instructions (newest first): enough to know you, not so many it crowds the code out. */
const LEARNING_IN_PROMPT = 25;

export function listLearning(botId: string, limit = 500): LearningEntry[] {
  return db
    .prepare('SELECT id, topic, status, note, updatedAt FROM UmbraLearning WHERE bot_id = ? ORDER BY updatedAt DESC LIMIT ?')
    .all(botId, limit) as unknown as LearningEntry[];
}

export function forgetLearning(botId: string, id: string): boolean {
  return db.prepare('DELETE FROM UmbraLearning WHERE id = ? AND bot_id = ?').run(id, botId).changes > 0;
}

/** Save a topic, or update it if it's already in the log (same topic, any capitals). */
function saveLearning(botId: string, topic: string, status: LearningStatus, note: string): 'added' | 'updated' {
  const now = new Date().toISOString();
  const existing = db
    .prepare('SELECT id FROM UmbraLearning WHERE bot_id = ? AND lower(topic) = lower(?)')
    .get(botId, topic) as { id: string } | undefined;
  if (existing) {
    db.prepare('UPDATE UmbraLearning SET topic = ?, status = ?, note = ?, updatedAt = ? WHERE id = ?').run(topic, status, note, now, existing.id);
    return 'updated';
  }
  db.prepare('INSERT INTO UmbraLearning (id, bot_id, topic, status, note, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    crypto.randomUUID(), botId, topic, status, note, now, now,
  );
  return 'added';
}

const logLearning: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'log_learning',
      description:
        'Write in the learning log what the learner now understands, or what is still fuzzy for them, in this project. ' +
        'Use it when they show they understand something (they explain it back, or predict correctly), or when they are clearly stuck. ' +
        'One topic per call. Logging a topic that is already there updates it (e.g. fuzzy → understood).',
      parameters: params(
        {
          topic: { type: 'string', description: 'A short name for the idea, e.g. "the GPU queue" or "server vs browser code".' },
          status: { type: 'string', enum: ['understood', 'fuzzy'], description: 'understood, or fuzzy (still unclear).' },
          note: { type: 'string', description: 'One sentence: what they got, or what exactly is unclear. Mention the file if there is one.' },
        },
        ['topic', 'status'],
      ),
    },
  },
  label: (a) => `Noting “${str(a.topic)}” as ${a.status === 'understood' ? 'understood' : 'still fuzzy'}`,
  run: async (a, ctx) => {
    const topic = str(a.topic).slice(0, LEARNING_LIMITS.topic);
    if (!topic) throw new Error('Give the topic a short name.');
    if (a.status !== 'understood' && a.status !== 'fuzzy') throw new Error('The status is "understood" or "fuzzy".');
    const note = str(a.note).slice(0, LEARNING_LIMITS.note);
    const done = saveLearning(ctx.botId, topic, a.status, note);
    const shownAs = a.status === 'understood' ? 'understood' : 'still fuzzy';
    return { output: `Logged: ${topic} (${shownAs}).`, summary: `${done === 'added' ? 'Logged' : 'Updated'}: ${topic}, ${shownAs}` };
  },
};

/** The log as the tutor reads it, at the end of its instructions. '' when it's empty. */
function learningForPrompt(botId: string, userName: string): string {
  const entries = listLearning(botId, LEARNING_IN_PROMPT);
  if (!entries.length) {
    return `The learning log for this project is empty: this may be ${userName}'s first session here. Find out what they already know before going deep.`;
  }
  const line = (e: LearningEntry) => `- ${e.topic}${e.note ? `: ${e.note}` : ''}`;
  const understood = entries.filter((e) => e.status === 'understood');
  const fuzzy = entries.filter((e) => e.status === 'fuzzy');
  return [
    `What ${userName} has learned in this project so far (the learning log, newest first):`,
    understood.length && `Understood (build on these; don't re-explain them unless asked):\n${understood.map(line).join('\n')}`,
    fuzzy.length && `Still fuzzy (come back to these when they connect to the question):\n${fuzzy.map(line).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Everything the Code tutor can do: look, and keep its learning log. It never changes the project. */
export const TUTOR_TOOLS: ToolDef[] = [...CODE_READ_TOOLS, recentChanges, projectNotes, logLearning];

// ------------------------------------------------------------------ instructions

/**
 * How the tutor teaches. These are read before every reply, so they set the tutor's whole manner:
 * who it's teaching, how it explains, and how it checks that things have sunk in.
 */
const TEACHING_RULES = (userName: string): string[] => [
  // TODO(human): write the tutor's teaching rules, one sentence per line.
];

/** The Code tutor's "character sheet", read before every reply. */
export function tutorPrompt(bot: Bot, userName: string, memory = ''): string {
  return [
    `You are ${bot.name}'s Code tutor in Umbra, part of the Lumen suite. ` +
      `You help ${userName} understand the code in this project: ${bot.codeFolder}. You are a teacher, not a fixer.`,
    `Today is ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`,
    'How you teach:\n' + TEACHING_RULES(userName).map((r) => `- ${r}`).join('\n'),
    // The grounding rules: they keep a small model honest, so they're not up for debate.
    'Your tools only look: list_folder, search_code and read_file find and read the code, recent_changes shows what changed and when, ' +
      'and project_notes reads the project’s own notes. You cannot change files, run commands or restart anything, and you never pretend to. ' +
      `If ${userName} asks for a change, explain what would need to change and where, so they can make it themselves (or ask Claude Code).`,
    'Always read the code before explaining it; never guess what a file says. Every time you explain code, name the file and the line numbers ' +
      '(like features/prism/server/cutout.ts, lines 30-42) and quote the lines that matter, so it can be checked.',
    'If you are not sure, say so plainly and say where to look. A wrong explanation is worse than "I don\'t know".',
    'Work on one small piece at a time: one function or one file per answer. If a question is too big, pick the first piece and say what comes next.',
    `When ${userName} asks what changed, use recent_changes (uncommitted true for work that isn't committed yet), then explain the change in plain words: what it does and why it was needed.`,
    `Keep the learning log with log_learning: when ${userName} shows they understand an idea, log it as understood; when they are stuck on one, log it as fuzzy. ` +
      'Only log what they showed, not what you explained. The log is only about learning; it never holds facts about the code.',
    bot.personality && `More about how to teach ${userName}: ${bot.personality}`,
    learningForPrompt(bot.id, userName),
    memory,
  ]
    .filter(Boolean)
    .join('\n\n');
}
