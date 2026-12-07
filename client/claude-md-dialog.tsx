import { type PluginSidebarItemProps, useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { claudeMdTargetRpc, type MemoryFile } from "../shared/claude-md";
import { Column, type Theme, useClaudeMd } from "./claude-md-panel";
import { showToast } from "./web";

/** Opens the dialog for a workspace; set while a dialog host is mounted. */
let opener: ((workspaceId: string) => void) | null = null;

/** Opens a file as a tab of a workspace; given by the plugin entry, which holds the client. */
let fileOpener: ((workspaceId: string, path: string) => void) | null = null;

export function setClaudeMdFileOpener(next: typeof fileOpener): void {
  fileOpener = next;
}

/** The folder of `file`, by either separator. */
function folderOf(file: string): string {
  const cut = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  return cut > 0 ? file.slice(0, cut) : file;
}

/** Shows the CLAUDE.md dialog for `workspaceId`; false when no dialog host is mounted. */
export function openClaudeMdDialog(workspaceId: string): boolean {
  if (!opener) return false;
  opener(workspaceId);
  return true;
}

/**
 * Mounted through a sidebar item, which draws no row: it only holds the CLAUDE.md dialog, so the
 * Command Center can open it over any screen.
 */
export function ClaudeMdDialogHost({ theme, layout }: PluginSidebarItemProps) {
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  useEffect(() => {
    // The first host mounted owns the dialog.
    if (opener) return;
    const open = (id: string) => setWorkspaceId(id);
    opener = open;
    return () => {
      if (opener === open) opener = null;
    };
  }, []);
  if (workspaceId === null) return null;
  return (
    <ClaudeMdDialog workspaceId={workspaceId} theme={theme} compact={layout.compact} onClose={() => setWorkspaceId(null)} />
  );
}

/**
 * The global CLAUDE.md and the project's memory files as two separate cards over the window,
 * side by side (stacked on narrow windows). The backdrop, the close button and Esc close it.
 */
function ClaudeMdDialog({
  workspaceId,
  theme,
  compact,
  onClose,
}: {
  workspaceId: string;
  theme: Theme;
  compact: boolean;
  onClose: () => void;
}) {
  const { files, project, shown, setPicked } = useClaudeMd(workspaceId);
  const findTarget = useRpc(claudeMdTargetRpc);
  // A link or file name in either file opens that file in a tab, found as doc-ask finds them:
  // as written, from the file's folder, the workspace, then by name; the dialog then closes.
  const openFile = (written: string, file: MemoryFile) => {
    const open = fileOpener;
    if (!open) return false;
    findTarget({ workspaceId, base: folderOf(file.path), written }).then(
      ({ path }) => {
        if (!path) return showToast(`존재하지 않는 경로입니다: ${written}`, true);
        open(workspaceId, path);
        onClose();
      },
      (error: unknown) => showToast(`열 수 없습니다: ${error instanceof Error ? error.message : String(error)}`, true),
    );
    return true;
  };
  const styles = useMemo(
    () => ({
      backdrop: { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)" },
      stage: {
        flex: 1,
        flexDirection: compact ? ("column" as const) : ("row" as const),
        gap: compact ? 12 : 20,
        padding: compact ? 12 : 32,
      },
      card: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
        overflow: "hidden" as const,
        shadowColor: "#000",
        shadowOpacity: 0.3,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 6 },
      },
      bar: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, flex: 1 },
      danger: { color: theme.colors.statusDanger, padding: 12 },
    }),
    [theme, compact],
  );
  const bar = (
    <View style={styles.bar}>
      <Text style={styles.muted} numberOfLines={1}>
        {files.isFetching ? "불러오는 중…" : "읽기 전용"}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="다시 읽기" onPress={() => void files.refetch()}>
        <Icon name="RefreshCw" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="닫기" onPress={onClose}>
        <Icon name="X" size={16} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
  const error = files.error ? (
    <Text style={styles.danger}>
      읽지 못했습니다: {files.error instanceof Error ? files.error.message : String(files.error)}
    </Text>
  ) : null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="닫기" style={styles.backdrop} onPress={onClose} />
      <View style={styles.stage} pointerEvents="box-none">
        <View style={styles.card}>
          {error ?? <Column title="전역" file={files.data?.global} theme={theme} onOpenFile={openFile} />}
        </View>
        <View style={styles.card}>
          {bar}
          {error ?? (
            <Column title="프로젝트" file={shown} theme={theme} tabs={project} onPick={setPicked} onOpenFile={openFile} />
          )}
        </View>
      </View>
    </Modal>
  );
}
