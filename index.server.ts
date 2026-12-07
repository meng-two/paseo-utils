import type { PluginServerContext } from "@getpaseo/plugin/server";
import { findClaudeMdTarget, readClaudeMd } from "./server/claude-md";
import { pathInfo, reveal } from "./server/paths";
import { openTerminal } from "./server/terminal";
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
  return () => {};
}
