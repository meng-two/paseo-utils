import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspaceSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  cwd: z.string(),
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

/** Unarchived workspaces of the source workspace's project, and the unarchived agents in them. */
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
    z.object({ kind: z.literal("new"), fromWorkspaceId: z.string(), title: z.string() }),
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
export const moveAgentsRpc = defineRpc({
  name: "move.agents",
  input: z.object({ agentIds: z.array(z.string()).min(1), targetWorkspaceId: z.string() }),
  output: z.object({ logFile: z.string() }),
});
