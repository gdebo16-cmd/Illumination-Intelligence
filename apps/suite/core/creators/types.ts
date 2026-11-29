// core/creators/types.ts - the shapes every tool shares: what a tool is, what it is handed, what it
// hands back, and the steps and cards the chat shows for it. They live in core so an app can offer
// tools to Flickers (through its plugin, core/creators/plugin.ts) without importing Umbra.
// Umbra passes them on from features/umbra/server/types.ts.

/** One tool use, as shown in the chat. */
export interface AgentStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
  links?: { title: string; url: string }[];
  image?: { url: string; prompt: string };
  /** Code helper: a suggested file change. */
  edit?: CodeEditView;
  /** Prod control: a request waiting for (or answered by) the user. */
  approval?: ApprovalView;
  /** Teams: the teammate who did this step's work, */
  bot?: { id: string; name: string; flame: string };
  /** …the tools that teammate used, */
  children?: AgentStep[];
  /** …and the full answer it gave the leader. */
  detail?: string;
  /**
   * A "Thinking" step (tool: 'thinking'): what the bot reasoned before acting or answering.
   * An "Update" step (tool: 'note'): what the bot said to you on the way, between its tools.
   */
  thought?: string;
  /** A finished "Thinking" step: how long it thought for. */
  seconds?: number;
}

/** A suggested change, as the chat shows it. */
export interface CodeEditView {
  id: string;
  path: string;
  diff: string;
  status: 'pending' | 'applied' | 'rejected' | 'failed';
  note?: string;
}

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'failed';

/** What a request is for: Prod control's restart, starting a Cursor cloud agent (features/umbra/server/cursor-agents.ts), or a risky Raider command / file change from a Coder Flicker (features/umbra/server/host-tools.ts). */
export type ApprovalKind = 'restart_prod' | 'cursor_launch' | 'host_command';

/** A request waiting for (or answered by) the user, as the chat shows it (Prod control, Cursor agents). */
export interface ApprovalView {
  id: string;
  kind: ApprovalKind;
  title: string;
  detail: string[];
  status: ApprovalStatus;
  /** After approval: how it is going ('running', then 'done' or 'failed'). */
  outcome?: 'running' | 'done' | 'failed';
  progress?: string;
  note?: string;
}

/** Who is running the tool: the profile and the bot. */
export interface ToolContext {
  userId: string;
  botId: string;
  /** 'low' when a background task is running, so live chats go first. */
  priority?: 'high' | 'low';
  /** Show progress on this tool's step while it is still running. */
  progress?: (update: Partial<Pick<AgentStep, 'summary' | 'children' | 'bot' | 'approval'>>) => void;
  /** The chat run this tool is part of (features/umbra/server/runs.ts), when there is one. */
  runId?: string;
  /** 0 for a run started from the chat, 1 for a job handed over by another Flicker. */
  depth?: number;
  /** Optional project folder host_ tools must stay inside (features/umbra/server/workspace-root.ts). */
  workspaceRoot?: string;
}

/** What a tool hands back: text for the model, plus anything the chat should show. */
export interface ToolResult {
  /** What the model reads. */
  output: string;
  /** A short line for the chat, e.g. "Found 5 results". */
  summary: string;
  /** Links the chat can show (search results, the page that was read). */
  links?: { title: string; url: string }[];
  /** A picture the chat can show. */
  image?: { url: string; prompt: string };
  /** The ids of the assets this made (core/assets/assets.ts): the contract's "results are assets". */
  assets?: string[];
  /** A file change the Code helper suggested, with Apply / Don't apply buttons in the chat. */
  edit?: CodeEditView;
  /** Something that needs the user's OK first (Prod control), with Approve / Deny buttons in the chat. */
  approval?: ApprovalView;
  /** A job handed to another Flicker: who did the work, the tools they used, and their full answer. */
  bot?: AgentStep['bot'];
  children?: AgentStep[];
  detail?: string;
  /** When set, the agent should stop the job after this tool: the same problem came back too many times. */
  halt?: string;
}

export interface ToolDef {
  /** The description the model reads (Ollama's "function" format). */
  schema: {
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  };
  /** What the chat says while it runs, e.g. "Searching the web for …". */
  label: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
  /**
   * True for a tool that only looks (read_plan): it changes nothing, so asking again with the same
   * arguments gives the same answer until something changes. The agent uses it to stop a model
   * that keeps asking for what it already has (features/umbra/server/agent.ts).
   */
  readOnly?: boolean;
}
