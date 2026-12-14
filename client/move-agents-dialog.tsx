import { type PluginSidebarItemProps, type PluginWorkspaceLayout, useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { moveAgentsRpc, moveSourcesRpc, moveTargetRpc } from "../shared/move-agents";
import { showToast } from "./web";

/** Opens the dialog for a workspace; set while a dialog host is mounted. */
let opener: ((workspaceId: string) => void) | null = null;

/** The layout of a workspace on this client; given by the plugin entry, which holds the client. */
let layoutOf: ((workspaceId: string) => PluginWorkspaceLayout) | null = null;

export function setMoveAgentsLayout(next: typeof layoutOf): void {
  layoutOf = next;
}

/** Shows the move dialog with `workspaceId` as the source; false when no dialog host is mounted. */
export function openMoveAgentsDialog(workspaceId: string): boolean {
  if (!opener) return false;
  opener(workspaceId);
  return true;
}

const NEW = "__new__";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A workspace created a moment ago may not be known to this client yet. */
async function layoutWhenKnown(workspaceId: string): Promise<PluginWorkspaceLayout> {
  if (!layoutOf) throw new Error("레이아웃을 사용할 수 없습니다.");
  for (let i = 0; ; i++) {
    const layout = layoutOf(workspaceId);
    try {
      layout.get();
      layout.focus("");
      return layout;
    } catch (error) {
      if (i >= 20) throw error;
      await sleep(250);
    }
  }
}

interface FileTab {
  id: string;
  path: string;
}

function fileTabs(workspaceId: string): FileTab[] {
  if (!layoutOf) return [];
  return layoutOf(workspaceId)
    .get()
    .tabs.filter((tab) => tab.panelId === "paseo/file" && typeof tab.params.path === "string")
    .map((tab) => ({ id: tab.id, path: String(tab.params.path) }));
}

/** Mounted through a sidebar item that draws no row: it only holds the move dialog. */
export function MoveAgentsDialogHost({ theme }: PluginSidebarItemProps) {
  const [initial, setInitial] = useState<string | null>(null);
  useEffect(() => {
    if (opener) return;
    const open = (id: string) => setInitial(id);
    opener = open;
    return () => {
      if (opener === open) opener = null;
    };
  }, []);
  if (initial === null) return null;
  return <MoveAgentsDialog key={initial} initial={initial} theme={theme} close={() => setInitial(null)} />;
}

function MoveAgentsDialog({
  initial,
  theme,
  close,
}: {
  initial: string;
  theme: PluginSidebarItemProps["theme"];
  close: () => void;
}) {
  const c = theme.colors;
  const listSources = useRpc(moveSourcesRpc);
  const prepareTarget = useRpc(moveTargetRpc);
  const startMove = useRpc(moveAgentsRpc);
  const sources = useQuery({ queryKey: ["paseo-utils", "move-sources", initial], queryFn: () => listSources({ workspaceId: initial }) });
  const [source, setSource] = useState(initial);
  const [target, setTarget] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [agents, setAgents] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<Set<string>>(new Set());
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  const workspaces = sources.data?.workspaces ?? [];
  const sourceAgents = (sources.data?.agents ?? []).filter((a) => a.workspaceId === source);
  const tabs = useMemo(() => fileTabs(source), [source]);
  const sourceWs = workspaces.find((w) => w.id === source);
  const targetWs = workspaces.find((w) => w.id === target);
  const chosenAgents = sourceAgents.filter((a) => agents.has(a.id));
  const running = chosenAgents.filter((a) => a.status === "running");
  const cwdChanges = targetWs ? chosenAgents.filter((a) => a.cwd.toLowerCase() !== targetWs.cwd.toLowerCase()) : [];
  const ready = !busy && target !== null && (agents.size > 0 || files.size > 0) && (target !== NEW || newTitle.trim() !== "");

  const pickSource = (id: string) => {
    setSource(id);
    setAgents(new Set());
    setFiles(new Set());
    if (target === id) setTarget(null);
    setArmed(false);
  };
  const toggle = (set: Set<string>, id: string, apply: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    apply(next);
    setArmed(false);
  };

  const submit = async () => {
    if (!ready || target === null) return;
    // Agents restart the daemon: ask twice.
    if (agents.size > 0 && !armed) return setArmed(true);
    setBusy(true);
    try {
      const { workspaceId: targetId } = await prepareTarget(
        target === NEW
          ? { kind: "new", fromWorkspaceId: source, title: newTitle.trim() }
          : { kind: "existing", workspaceId: target },
      );
      if (files.size > 0 || agents.size > 0) {
        const from = await layoutWhenKnown(source);
        if (files.size > 0) {
          const to = await layoutWhenKnown(targetId);
          for (const tab of tabs.filter((t) => files.has(t.id))) {
            to.open({ panelId: "paseo/file", params: { path: tab.path } }, { intent: "background" });
            from.close(tab.id);
          }
        }
        // The agents' tabs would point at agents that left the workspace.
        for (const tab of from.get().tabs) {
          if (typeof tab.params.agentId === "string" && agents.has(tab.params.agentId)) from.close(tab.id);
        }
      }
      if (agents.size > 0) {
        await startMove({ agentIds: [...agents], targetWorkspaceId: targetId });
        showToast("데몬을 재시작해 에이전트를 옮깁니다. 다시 연결되면 결과 알림이 뜹니다.");
      } else {
        showToast(`파일 탭 ${files.size}개를 옮겼습니다.`);
      }
      close();
    } catch (error) {
      showToast(`이동 실패: ${error instanceof Error ? error.message : String(error)}`, true);
      setBusy(false);
      setArmed(false);
    }
  };

  const label = { color: c.foregroundMuted, fontSize: 12, marginTop: 6 } as const;
  const row = (selected: boolean, disabled = false) =>
    ({
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: selected ? c.surface2 : "transparent",
      opacity: disabled ? 0.4 : 1,
    }) as const;
  const text = { color: c.foreground, fontSize: 13, flexShrink: 1 } as const;
  const muted = { color: c.foregroundMuted, fontSize: 12 } as const;
  const mark = (on: boolean) => <Text style={{ color: on ? c.accent : c.foregroundMuted, width: 16 }}>{on ? "☑" : "☐"}</Text>;
  const dot = (on: boolean) => <Text style={{ color: on ? c.accent : c.foregroundMuted, width: 16 }}>{on ? "◉" : "○"}</Text>;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable
        accessibilityLabel="닫기"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
        onPress={close}
      />
      <View style={{ flex: 1, alignItems: "center", paddingVertical: 60, paddingHorizontal: 16 }} pointerEvents="box-none">
        <View
          style={{
            width: "100%",
            maxWidth: 760,
            maxHeight: "100%",
            borderRadius: 10,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface0,
            padding: 14,
            gap: 6,
          }}
        >
          <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>워크스페이스 이동</Text>
          {sources.isLoading ? <Text style={muted}>불러오는 중…</Text> : null}
          {sources.error ? <Text style={{ color: c.statusDanger, fontSize: 12 }}>{String(sources.error)}</Text> : null}
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 2 }}>
            <Text style={label}>보낼 워크스페이스</Text>
            {workspaces.map((w) => (
              <Pressable key={w.id} style={row(w.id === source)} onPress={() => pickSource(w.id)}>
                {dot(w.id === source)}
                <Text style={text} numberOfLines={1}>{w.name}</Text>
                <Text style={muted} numberOfLines={1}>{w.cwd}</Text>
              </Pressable>
            ))}

            <Text style={label}>옮길 에이전트</Text>
            {sourceAgents.length === 0 ? <Text style={muted}>  없음</Text> : null}
            {sourceAgents.map((a) => (
              <Pressable key={a.id} style={row(agents.has(a.id))} onPress={() => toggle(agents, a.id, setAgents)}>
                {mark(agents.has(a.id))}
                <Text style={text} numberOfLines={1}>{a.title}</Text>
                <Text style={{ fontSize: 12, color: a.status === "running" ? c.statusDanger : c.foregroundMuted }}>{a.status}</Text>
              </Pressable>
            ))}

            <Text style={label}>옮길 파일 탭 (이 창에 열린 것)</Text>
            {tabs.length === 0 ? <Text style={muted}>  없음</Text> : null}
            {tabs.map((t) => (
              <Pressable key={t.id} style={row(files.has(t.id))} onPress={() => toggle(files, t.id, setFiles)}>
                {mark(files.has(t.id))}
                <Text style={text} numberOfLines={1}>{t.path}</Text>
              </Pressable>
            ))}

            <Text style={label}>받을 워크스페이스</Text>
            <Pressable style={row(target === NEW)} onPress={() => (setTarget(NEW), setArmed(false))}>
              {dot(target === NEW)}
              <Text style={text}>새 워크스페이스 ({sourceWs?.cwd ?? ""})</Text>
            </Pressable>
            {target === NEW ? (
              <TextInput
                autoFocus
                value={newTitle}
                onChangeText={setNewTitle}
                placeholder="새 워크스페이스 이름"
                placeholderTextColor={c.foregroundMuted}
                style={{
                  color: c.foreground,
                  fontSize: 13,
                  marginLeft: 34,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: c.border,
                }}
              />
            ) : null}
            {workspaces
              .filter((w) => w.id !== source)
              .map((w) => (
                <Pressable key={w.id} style={row(w.id === target)} onPress={() => (setTarget(w.id), setArmed(false))}>
                  {dot(w.id === target)}
                  <Text style={text} numberOfLines={1}>{w.name}</Text>
                  <Text style={muted} numberOfLines={1}>{w.cwd}</Text>
                </Pressable>
              ))}
          </ScrollView>

          {agents.size > 0 ? (
            <View style={{ gap: 2, paddingTop: 6 }}>
              <Text style={{ color: c.statusDanger, fontSize: 12 }}>
                에이전트를 옮기려면 데몬을 껐다 켭니다. 이 호스트의 모든 에이전트의 진행 중인 턴이 끊깁니다(터미널은 유지).
              </Text>
              {running.length > 0 ? (
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>실행 중: {running.map((a) => a.title).join(", ")}</Text>
              ) : null}
              {cwdChanges.length > 0 ? (
                <Text style={{ color: c.statusDanger, fontSize: 12 }}>
                  작업 폴더가 바뀝니다({cwdChanges.map((a) => a.title).join(", ")} → {targetWs?.cwd}). Claude 세션 파일은 옛 폴더 기준이라 이어서 대화(resume)가 안 될 수 있습니다.
                </Text>
              ) : null}
            </View>
          ) : null}

          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 8 }}>
            <Pressable onPress={close} style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 6, borderWidth: 1, borderColor: c.border }}>
              <Text style={text}>취소</Text>
            </Pressable>
            <Pressable
              disabled={!ready}
              onPress={submit}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 6,
                backgroundColor: armed ? c.statusDanger : c.accent,
                opacity: ready ? 1 : 0.4,
              }}
            >
              <Text style={{ color: c.accentForeground ?? c.surface0, fontSize: 13, fontWeight: "600" }}>
                {busy ? "옮기는 중…" : armed ? "데몬 재시작하고 이동" : "이동"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
