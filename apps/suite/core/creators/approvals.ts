// core/creators/approvals.ts - "ask the person first", for any app's tool.
//
// A tool that is about to do something risky shows a card with Approve and Deny in the chat and
// waits for the answer. The cards belong to Umbra (features/umbra/server/prod-control.ts), which
// plugs them in as the suite's approval desk (core/creators/plugin.ts), so a tool in another app
// can ask without importing Umbra.

import { approvals } from './plugin';
import type { ApprovalView, ToolContext, ToolResult } from './types';

const POLL_MS = 1000;

/** Files and folders that hold passwords, keys or tokens: never read, written or run through a command. */
const SAFE_ENV_TEMPLATE = /\.env\.(example|sample|template|defaults?)$/i;
const SECRET_PATH =
  /(^|[\\/])\.env(\.[\w-]+)?$|\.(pem|key|pfx|p12|ppk|kdbx)$|(^|[\\/])id_(rsa|ed25519|ecdsa|dsa)|(^|[\\/])api-key[\w.-]*$|refract_ed25519|(^|[\\/])\.(ssh|gnupg|aws|azure|kube)([\\/]|$)|(^|[\\/])\.(npmrc|netrc|git-credentials|pypirc)$|(^|[\\/])credentials(\.\w+)?$/i;
export const isSecretPath = (p: string): boolean => SECRET_PATH.test(p) && !SAFE_ENV_TEMPLATE.test(p);

/**
 * Show a card and wait for the person's answer. Gives back the approved card (`view`), or, when
 * they said no or never answered, the `result` the tool should return as it is. `what` names the
 * thing that would have run, for the message the model reads.
 */
export async function askFirst(
  ctx: ToolContext,
  title: string,
  detail: string[],
  what: string,
): Promise<{ view: ApprovalView } | { result: ToolResult }> {
  const desk = approvals();
  let view: ApprovalView = desk.request(ctx, 'host_command', title, detail);
  ctx.progress?.({ summary: 'Waiting for your OK', approval: view });
  let shown = JSON.stringify(view);
  for (;;) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const now = desk.current(view.id);
    if (!now) throw new Error('The request went missing.');
    view = now;
    const key = JSON.stringify(view);
    if (key !== shown) {
      shown = key;
      ctx.progress?.({ summary: view.status === 'pending' ? 'Waiting for your OK' : view.status, approval: view });
    }
    if (view.status !== 'pending') break;
  }
  if (view.status === 'expired') {
    return { result: { output: `The user didn't answer within 10 minutes, so ${what} did not run. Nothing changed.`, summary: 'No answer, so nothing ran', approval: view } };
  }
  if (view.status === 'denied') {
    return { result: { output: `The user said no, so ${what} did not run. Nothing changed. Don't try the same thing again; do something else or ask what they would like.`, summary: 'You said no, so nothing ran', approval: view } };
  }
  if (view.status !== 'approved') {
    return { result: { output: `The request couldn't go ahead: ${view.note ?? 'unknown reason'}. ${what} did not run.`, summary: "Couldn't run", approval: view } };
  }
  return { view };
}

/** After an approval: record how the work is going, so a reloaded chat shows it too. */
export const setApprovalOutcome = (id: string, outcome: NonNullable<ApprovalView['outcome']>, progress: string) =>
  approvals().setOutcome(id, outcome, progress);
