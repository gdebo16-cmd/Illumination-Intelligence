// Types the Umbra agent files share: a tool, what it gets and gives back, and the steps the chat
// shows. The shapes themselves live in core/creators/types.ts (any app's plugin can offer tools);
// they are passed on from here so Umbra's files keep one place to import from.

export type {
  AgentStep,
  ApprovalKind,
  ApprovalStatus,
  ApprovalView,
  CodeEditView,
  ToolContext,
  ToolDef,
  ToolResult,
} from '@/core/creators/types';

/** Added to every file read: models often copy the "12: " line numbers into an edit, which then never matches. */
export const COPY_HINT =
  '\n\n(The "12: " line numbers are only for reference. When you edit, copy the text exactly as it is in the file, without the line numbers.)';
