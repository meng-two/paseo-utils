import { type PluginWorkspacePanelProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { claudeMdRpc, type MemoryFile } from "../shared/claude-md";
import { interceptFileClicks } from "./web";

export const CLAUDE_MD_PANEL_ID = "claude-md";

export type Theme = PluginWorkspacePanelProps["theme"];

/**
 * The workspace's memory files, read by the daemon, and the project file shown: the one the
 * reader picked, else the first that exists.
 */
export function useClaudeMd(workspaceId: string) {
  const read = useRpc(claudeMdRpc);
  const files = useQuery({
    queryKey: ["paseo-utils", "claude-md", workspaceId],
    queryFn: () => read({ workspaceId }),
    enabled: workspaceId !== "",
  });
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [workspaceId]);
  const project = files.data?.project ?? [];
  const shown = project.find((file) => file.label === picked) ?? project.find((file) => file.text !== null) ?? project[0];
  return { files, project, shown, setPicked };
}

/**
 * Claude Code's memory files side by side: the global `CLAUDE.md` on the left, the workspace's
 * project files on the right, one tab each. Read-only; `@` imports are shown as written.
 */
export function ClaudeMdPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const { files, project, shown, setPicked } = useClaudeMd(workspaceId);

  const styles = useMemo(
    () => ({
      screen: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
      bar: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      danger: { color: theme.colors.statusDanger, padding: 12 },
      columns: { flex: 1, minHeight: 0, flexDirection: layout.compact ? ("column" as const) : ("row" as const) },
      divider: layout.compact
        ? { borderTopWidth: 1, borderTopColor: theme.colors.border }
        : { borderLeftWidth: 1, borderLeftColor: theme.colors.border },
    }),
    [theme, layout.compact],
  );

  return (
    <View style={styles.screen}>
      <View style={styles.bar}>
        <Text style={[styles.muted, { flex: 1 }]} numberOfLines={1}>
          {files.isFetching ? "불러오는 중…" : "읽기 전용"}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="다시 읽기" onPress={() => void files.refetch()}>
          <Icon name="RefreshCw" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {files.error ? (
        <Text style={styles.danger}>
          읽지 못했습니다: {files.error instanceof Error ? files.error.message : String(files.error)}
        </Text>
      ) : (
        <View style={styles.columns}>
          <Column title="전역" file={files.data?.global} theme={theme} />
          <View style={[{ flex: 1, minHeight: 0 }, styles.divider]}>
            <Column
              title="프로젝트"
              file={shown}
              theme={theme}
              tabs={project}
              onPick={setPicked}
            />
          </View>
        </View>
      )}
    </View>
  );
}

/** One file: a header with its name (and tabs to switch files), its path, and its rendered text. */
export function Column({
  title,
  file,
  theme,
  tabs,
  onPick,
  onOpenFile,
}: {
  title: string;
  file: MemoryFile | undefined;
  theme: Theme;
  tabs?: MemoryFile[];
  onPick?: (label: string) => void;
  /**
   * Opens what a clicked link or file name in the text names, `written` as in `file`; returns
   * whether it took the click. Without it, Paseo's own link handling stays.
   */
  onOpenFile?: (written: string, file: MemoryFile) => boolean;
}) {
  const styles = useMemo(
    () => ({
      column: { flex: 1, minHeight: 0 },
      header: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingHorizontal: 12,
        paddingTop: 10,
      },
      title: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" as const, marginRight: 4 },
      tab: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1 },
      path: { color: theme.colors.foregroundMuted, fontSize: 11, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6 },
      muted: { color: theme.colors.foregroundMuted, padding: 12 },
      body: { paddingHorizontal: 12, paddingBottom: 16 },
    }),
    [theme],
  );
  return (
    <View style={styles.column}>
      <View style={styles.header}>
        <Text style={styles.title}>{title}</Text>
        {tabs?.map((tab) => {
          const selected = tab.label === file?.label;
          return (
            <Pressable
              key={tab.label}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              // A missing file has nothing to show.
              disabled={tab.text === null}
              onPress={() => onPick?.(tab.label)}
              style={[
                styles.tab,
                {
                  borderColor: selected ? theme.colors.accent : theme.colors.border,
                  backgroundColor: selected ? theme.colors.accent : "transparent",
                  opacity: tab.text === null && !selected ? 0.5 : 1,
                },
              ]}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: selected
                    ? theme.colors.accentForeground
                    : tab.text === null
                      ? theme.colors.foregroundMuted
                      : theme.colors.foreground,
                }}
              >
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {file ? (
        <>
          <Text style={styles.path} numberOfLines={1} selectable>
            {file.path}
          </Text>
          {file.text === null ? (
            <Text style={styles.muted}>파일 없음</Text>
          ) : (
            <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={styles.body}>
              <FileLinks file={file} onOpenFile={onOpenFile} />
            </ScrollView>
          )}
        </>
      ) : null}
    </View>
  );
}

/** `file`'s rendered text, whose link and file name clicks go to `onOpenFile` when given. */
function FileLinks({
  file,
  onOpenFile,
}: {
  file: MemoryFile;
  onOpenFile?: (written: string, file: MemoryFile) => boolean;
}) {
  const host = useRef<View>(null);
  const open = useRef(onOpenFile);
  open.current = onOpenFile;
  const enabled = Boolean(onOpenFile);
  useEffect(
    () => (enabled ? interceptFileClicks(host.current, (written) => open.current?.(written, file) ?? false) : undefined),
    [enabled, file],
  );
  return (
    <View ref={host}>
      <Markdown>{file.text ?? ""}</Markdown>
    </View>
  );
}
