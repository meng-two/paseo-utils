import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspaceSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  /** What the app's sidebar keys the project by in its stored order. */
  projectKey: z.string(),
  name: z.string(),
  cwd: z.string(),
  createdAt: z.string().nullable(),
});

const agentSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  status: z.string(),
  cwd: z.string(),
});

export type MoveWorkspace = z.infer<typeof workspaceSchema>;
export type MoveAgent = z.infer<typeof agentSchema>;

/** Every workspace the sidebar shows (plus `workspaceId`), and the unarchived agents in them. */
export const moveSourcesRpc = defineRpc({
  name: "move.sources",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ workspaces: z.array(workspaceSchema), agents: z.array(agentSchema) }),
});

/** Creates the target workspace when asked, and returns its id. */
export const moveTargetRpc = defineRpc({
  name: "move.target",
  input: z.union([
    z.object({ kind: z.literal("existing"), workspaceId: z.string() }),
    z.object({ kind: z.literal("new"), fromWorkspaceId: z.string(), projectId: z.string().optional(), title: z.string() }),
  ]),
  output: z.object({ workspaceId: z.string() }),
});

/** Renames an agent on the running daemon; no restart. */
export const renameAgentRpc = defineRpc({
  name: "move.rename-agent",
  input: z.object({ agentId: z.string(), name: z.string().min(1) }),
  output: z.object({}),
});

/**
 * Starts a detached helper that stops the daemon, rewrites the agents' records to the target
 * workspace, and starts the daemon again. Resolves before the daemon stops.
 */
const fileTabSchema = z.object({ tabId: z.string(), path: z.string() });

export const moveAgentsRpc = defineRpc({
  name: "move.agents",
  input: z.object({
    agentIds: z.array(z.string()).min(1),
    sourceWorkspaceId: z.string(),
    /** An existing workspace, or `newTitle` for one created when the move actually runs. */
    targetWorkspaceId: z.string().optional(),
    newTitle: z.string().optional(),
    newProjectId: z.string().optional(),
    /** File tabs of the source that move with the agents. */
    files: z.array(fileTabSchema).optional(),
  }),
  /** `queued`: an agent is working, so the move waits until every one of them is done. */
  output: z.object({ queued: z.boolean() }),
});

const logEntrySchema = z.object({ at: z.string(), level: z.enum(["info", "error"]), message: z.string() });
export type MoveLogEntry = z.infer<typeof logEntrySchema>;

const queueEntrySchema = z.object({
  id: z.string(),
  agentIds: z.array(z.string()),
  agentTitles: z.array(z.string()),
  sourceWorkspaceId: z.string(),
  /** Null until a new target is created, which happens when the move runs. */
  targetWorkspaceId: z.string().nullable(),
  newTitle: z.string().optional(),
  newProjectId: z.string().optional(),
  files: z.array(fileTabSchema).optional(),
  sourceName: z.string(),
  targetName: z.string(),
  createdAt: z.string(),
  /** Set when the host went idle: clients close the agents' old tabs, then the daemon restarts. */
  closingSince: z.string().nullable().optional(),
  tabsClosed: z.boolean().optional(),
});
export type MoveQueueEntry = z.infer<typeof queueEntrySchema>;

/** Moves waiting for their agents to finish, and the log, newest first. */
export const moveQueueRpc = defineRpc({
  name: "move.queue",
  input: z.object({}),
  output: z.object({ queue: z.array(queueEntrySchema), log: z.array(logEntrySchema) }),
});

/** A client closed the old tabs of these closing moves' agents. */
export const moveTabsClosedRpc = defineRpc({
  name: "move.tabs-closed",
  input: z.object({ ids: z.array(z.string()) }),
  output: z.object({}),
});

export const moveCancelRpc = defineRpc({
  name: "move.cancel",
  input: z.object({ id: z.string() }),
  output: z.object({}),
});

export const moveClearLogRpc = defineRpc({
  name: "move.clear-log",
  input: z.object({}),
  output: z.object({}),
});
