import type { PluginServerContext } from "@getpaseo/plugin/server";
import { findClaudeMdTarget, readClaudeMd } from "./server/claude-md";
import { pathInfo, reveal } from "./server/paths";
import { moveSources, moveTarget, renameAgent } from "./server/move-agents";
import { cancelQueued, clearLog, getQueue, requestMove, setPaseo, startMoveQueue, tabsClosed } from "./server/move-queue";
import { openTerminal } from "./server/terminal";
import {
  moveAgentsRpc,
  moveCancelRpc,
  moveClearLogRpc,
  moveQueueRpc,
  moveSourcesRpc,
  moveTabsClosedRpc,
  moveTargetRpc,
  renameAgentRpc,
} from "./shared/move-agents";
import { claudeMdRpc, claudeMdTargetRpc } from "./shared/claude-md";
import { pathInfoRpc, revealRpc } from "./shared/paths";
import { openTerminalRpc } from "./shared/terminal";

export default function contribute(server: PluginServerContext) {
  server.handle(openTerminalRpc, ({ workspaceId, path }, { paseo }) => openTerminal(paseo, workspaceId, path));
  server.handle(revealRpc, ({ workspaceId, path }, { paseo }) => reveal(paseo, workspaceId, path));
  server.handle(pathInfoRpc, ({ workspaceId, path, find }, { paseo }) => pathInfo(paseo, workspaceId, path, find));
  server.handle(claudeMdRpc, ({ workspaceId }, { paseo }) => readClaudeMd(paseo, workspaceId));
  server.handle(claudeMdTargetRpc, ({ workspaceId, base, written }, { paseo }) =>
    findClaudeMdTarget(paseo, workspaceId, base, written),
  );
  server.handle(moveSourcesRpc, ({ workspaceId }) => moveSources(workspaceId));
  server.handle(moveTargetRpc, (input, { paseo }) => moveTarget(paseo, input));
  server.handle(renameAgentRpc, ({ agentId, name }) => renameAgent(agentId, name));
  const notify = (title: string, body: string) => {
    server.notifications
      .send({ title, body, key: `paseo-utils-move-${Date.now()}` })
      .catch((error) => console.error("[move-agents] Failed to notify", error));
  };
  server.handle(moveAgentsRpc, (input, { paseo }) => (setPaseo(paseo), requestMove(input, notify)));
  // Clients poll this, so a queue restored after a restart gets the SDK too.
  server.handle(moveQueueRpc, (_, { paseo }) => (setPaseo(paseo), getQueue()));
  server.handle(moveTabsClosedRpc, async ({ ids }) => (await tabsClosed(ids, notify), {}));
  server.handle(moveCancelRpc, async ({ id }) => (await cancelQueued(id), {}));
  server.handle(moveClearLogRpc, async () => (await clearLog(), {}));
  // Reports the last move's result (a move restarts the daemon), then runs queued moves.
  const stopQueue = startMoveQueue(notify);
  return () => stopQueue();
}
