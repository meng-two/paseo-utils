import type { PluginClientContext } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { ClaudeMdDialogHost, openClaudeMdDialog, setClaudeMdFileOpener } from "./client/claude-md-dialog";
import { CLAUDE_MD_PANEL_ID, ClaudeMdPanel } from "./client/claude-md-panel";
import {
  installAltWheelScroll,
  installOpenTerminalShortcut,
  installPathShortcuts,
  installUserMessageJump,
  selectionLines,
  showToast,
} from "./client/web";
import { withLines } from "./shared/locate";
import { pathInfoRpc, revealRpc } from "./shared/paths";
import { openTerminalRpc } from "./shared/terminal";

function failed(error: unknown): void {
  console.error("[paseo-utils]", error);
  showToast(error instanceof Error ? error.message : String(error), true);
}

export default function contribute(client: PluginClientContext) {
  async function copyPath(workspaceId: string, filePath: string, absolute: boolean) {
    const selection = selectionLines();
    const info = await client.rpc(pathInfoRpc, {
      workspaceId,
      path: filePath,
      find: selection?.kind === "text" ? { text: selection.text, occurrence: selection.occurrence } : undefined,
    });
    const text = withLines(absolute ? info.absolute : info.relative, selection?.kind === "lines" ? selection : info.lines);
    await copyText(text);
    showToast(`복사됨: ${text}`);
  }

  setClaudeMdFileOpener((workspaceId, path) => {
    try {
      client.workspaceLayout(workspaceId).open({ panelId: "paseo/file", params: { path } });
    } catch (error) {
      failed(error);
    }
  });
  const removals = [
    client.addWorkspacePanel({
      id: CLAUDE_MD_PANEL_ID,
      title: "CLAUDE.md",
      icon: "FileText",
      Component: ClaudeMdPanel,
    }),
    // Draws no row: it holds the CLAUDE.md dialog so it can open over any screen.
    client.addSidebarHeaderItem({ id: "claude-md-dialog", title: "CLAUDE.md 보기", Component: ClaudeMdDialogHost }),
    client.addCommandCenterItem({
      id: "open-claude-md",
      title: "CLAUDE.md 보기 (전역 / 프로젝트)",
      icon: "FileText",
      keywords: ["claude", "claude.md", "memory", "메모리", "지침"],
      context: "workspace",
      onSelect({ workspace, workspaceLayout }) {
        // A tab when the dialog's host is not mounted, such as with the sidebar hidden.
        if (!openClaudeMdDialog(workspace.id)) workspaceLayout.open({ panelId: CLAUDE_MD_PANEL_ID });
      },
    }),
    installAltWheelScroll(),
    installUserMessageJump(),
    installOpenTerminalShortcut(({ workspaceId, filePath }) => {
      client.rpc(openTerminalRpc, { workspaceId, path: filePath ?? undefined }).catch((error) => {
        console.error("[paseo-utils] Failed to open terminal", error);
      });
    }),
    installPathShortcuts(
      ({ workspaceId, filePath }) => {
        client.rpc(revealRpc, { workspaceId, path: filePath ?? undefined }).catch(failed);
      },
      ({ workspaceId, filePath }, absolute) => {
        if (!filePath) return showToast("파일 탭이 아닙니다.", true);
        copyPath(workspaceId, filePath, absolute).catch(failed);
      },
    ),
  ];
  return () => {
    setClaudeMdFileOpener(null);
    for (const remove of removals) remove();
  };
}
