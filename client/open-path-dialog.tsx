import { type PluginSidebarItemProps, useRpc } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { Modal, Pressable, Text, TextInput, View } from "react-native";
import { claudeMdTargetRpc } from "../shared/claude-md";
import { showToast } from "./web";

/** Opens the dialog for a workspace; set while a dialog host is mounted. */
let opener: ((workspaceId: string) => void) | null = null;

/** Opens a file as a tab of a workspace; given by the plugin entry, which holds the client. */
let fileOpener: ((workspaceId: string, path: string) => void) | null = null;

export function setOpenPathFileOpener(next: typeof fileOpener): void {
  fileOpener = next;
}

/** Shows the path dialog for `workspaceId`; false when no dialog host is mounted. */
export function openPathDialog(workspaceId: string): boolean {
  if (!opener) return false;
  opener(workspaceId);
  return true;
}

/** A pasted path without surrounding whitespace and quotes. */
function cleanPath(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/g, "").trim();
}

/** Mounted through a sidebar item that draws no row: it only holds the path dialog. */
export function OpenPathDialogHost({ theme }: PluginSidebarItemProps) {
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const findTarget = useRpc(claudeMdTargetRpc);
  useEffect(() => {
    if (opener) return;
    const open = (id: string) => {
      setText("");
      setWorkspaceId(id);
    };
    opener = open;
    return () => {
      if (opener === open) opener = null;
    };
  }, []);
  if (workspaceId === null) return null;
  const close = () => setWorkspaceId(null);
  const submit = () => {
    const written = cleanPath(text);
    const open = fileOpener;
    if (!written || !open) return;
    // An absolute path as written; a relative one from the workspace directory.
    findTarget({ workspaceId, base: "", written }).then(
      ({ path }) => {
        if (!path) return showToast(`존재하지 않는 파일입니다: ${written}`, true);
        open(workspaceId, path);
        close();
      },
      (error: unknown) => showToast(`열 수 없습니다: ${error instanceof Error ? error.message : String(error)}`, true),
    );
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable
        accessibilityLabel="닫기"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
        onPress={close}
      />
      <View style={{ flex: 1, alignItems: "center", paddingTop: 80, paddingHorizontal: 16 }} pointerEvents="box-none">
        <View
          style={{
            width: "100%",
            maxWidth: 700,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
            padding: 12,
            gap: 8,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>파일 경로를 입력하고 Enter</Text>
          <TextInput
            autoFocus
            value={text}
            onChangeText={setText}
            onSubmitEditing={submit}
            placeholder="C:\path\to\file.md"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCorrect={false}
            autoCapitalize="none"
            style={{
              color: theme.colors.foreground,
              fontSize: 14,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          />
        </View>
      </View>
    </Modal>
  );
}
