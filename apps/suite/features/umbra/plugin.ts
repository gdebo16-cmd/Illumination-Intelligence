// features/umbra/plugin.ts - what Umbra offers the rest of the suite (core/creators/plugin.ts):
// the approval desk. A tool in any app can show an Approve / Deny card in the chat and wait for the
// answer (core/creators/approvals.ts); the cards themselves are kept here, in prod-control.ts.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { currentApproval, requestApproval, setApprovalOutcome } from './server/prod-control';

export const UMBRA_PLUGIN: Plugin = {
  app: 'umbra',
  approvals: { request: requestApproval, current: currentApproval, setOutcome: setApprovalOutcome },
};
