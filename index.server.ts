import type { PluginServerContext } from "@getpaseo/plugin/server";
import { findClaudeMdTarget, readClaudeMd } from "./server/claude-md";
import { pathInfo, reveal } from "./server/paths";
import { moveAgents, moveSources, moveTarget, renameAgent, takeMoveResult } from "./server/move-agents";
import { openTerminal } from "./server/terminal";
import { moveAgentsRpc, moveSourcesRpc, moveTargetRpc, renameAgentRpc } from "./shared/move-agents";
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
  server.handle(moveAgentsRpc, ({ agentIds, targetWorkspaceId }) => moveAgents(agentIds, targetWorkspaceId));
  // A move restarts the daemon, so its result is reported by the next start.
  takeMoveResult()
    .then((result) => {
      if (!result) return;
      const ok = result.errors.length === 0;
      return server.notifications.send({
        title: ok ? "에이전트 이동 완료" : "에이전트 이동 중 문제 발생",
        body: [
          result.moved.length ? `이동: ${result.moved.join(", ")}` : "이동된 에이전트 없음",
          ...result.errors,
          `로그: ${result.logFile}`,
        ].join("\n"),
        key: "paseo-utils-move-agents",
      });
    })
    .catch((error) => console.error("[move-agents] Failed to report result", error));
  return () => {};
}
