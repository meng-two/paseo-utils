import type { PluginClientContext } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { ClaudeMdDialogHost, openClaudeMdDialog, setClaudeMdFileOpener } from "./client/claude-md-dialog";
import { CLAUDE_MD_PANEL_ID, ClaudeMdPanel } from "./client/claude-md-panel";
import { MoveAgentsDialogHost, openMoveAgentsDialog, setMoveAgentsLayout } from "./client/move-agents-dialog";
import { OpenPathDialogHost, openPathDialog, setOpenPathFileOpener } from "./client/open-path-dialog";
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

  const openFile = (workspaceId: string, path: string) => {
    try {
      client.workspaceLayout(workspaceId).open({ panelId: "paseo/file", params: { path } });
    } catch (error) {
      failed(error);
    }
  };
  setClaudeMdFileOpener(openFile);
  setOpenPathFileOpener(openFile);
  setMoveAgentsLayout((workspaceId) => client.workspaceLayout(workspaceId));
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
    client.addSidebarHeaderItem({ id: "open-path-dialog", title: "경로로 파일 열기", Component: OpenPathDialogHost }),
    client.addAction({
      id: "open-path",
      title: "경로로 파일 열기",
      icon: "FileInput",
      context: "workspace",
      run({ workspace }) {
        if (!openPathDialog(workspace.id)) showToast("사이드바가 숨겨져 있어 열 수 없습니다.", true);
      },
    }),
    client.addKeybinding({ action: "open-path", combo: "Mod+Shift+O" }),
    client.addCommandCenterItem({ id: "open-path", action: "open-path", keywords: ["path", "경로", "open"] }),
    client.addSidebarHeaderItem({ id: "move-agents-dialog", title: "워크스페이스 관리", Component: MoveAgentsDialogHost }),
    client.addCommandCenterItem({
      id: "move-agents",
      title: "워크스페이스 관리 — 에이전트·파일 탭 이동, 에이전트 이름 변경 · wsmanage",
      icon: "ArrowRightLeft",
      keywords: ["wsmanage", "manage", "관리", "rename", "이름", "move", "workspace", "agent", "이동", "워크스페이스", "에이전트"],
      context: "workspace",
      onSelect({ workspace }) {
        if (!openMoveAgentsDialog(workspace.id)) showToast("사이드바가 숨겨져 있어 열 수 없습니다.", true);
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
    setOpenPathFileOpener(null);
    setMoveAgentsLayout(null);
    for (const remove of removals) remove();
  };
}
