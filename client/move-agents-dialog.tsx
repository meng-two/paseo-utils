import { type PluginSidebarItemProps, type PluginWorkspaceLayout, useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { type MoveAgent, moveAgentsRpc, moveSourcesRpc, moveTargetRpc, renameAgentRpc } from "../shared/move-agents";
import { showToast, sidebarOrder } from "./web";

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

/** One row of the source list: an agent (with or without a tab) or a file tab. */
type Item =
  | { kind: "agent"; key: string; agent: MoveAgent; tabId: string | null }
  | { kind: "file"; key: string; tabId: string; path: string };

/** The source workspace's agent and file tabs in the order they are shown, then agents with no tab. */
function sourceItems(workspaceId: string, agents: MoveAgent[]): Item[] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const items: Item[] = [];
  const seen = new Set<string>();
  if (layoutOf) {
    const state = layoutOf(workspaceId).get();
    const tabs = new Map(state.tabs.map((t) => [t.id, t]));
    const order = [...state.panes.flatMap((p) => p.tabIds), ...state.tabs.map((t) => t.id)];
    for (const id of order) {
      const tab = tabs.get(id);
      if (!tab || seen.has(id)) continue;
      seen.add(id);
      const agent = typeof tab.params.agentId === "string" ? byId.get(tab.params.agentId) : undefined;
      if (agent && !seen.has(agent.id)) {
        seen.add(agent.id);
        items.push({ kind: "agent", key: agent.id, agent, tabId: tab.id });
      } else if (tab.panelId === "paseo/file" && typeof tab.params.path === "string") {
        items.push({ kind: "file", key: tab.id, tabId: tab.id, path: tab.params.path });
      }
    }
  }
  for (const agent of agents) {
    if (!seen.has(agent.id)) items.push({ kind: "agent", key: agent.id, agent, tabId: null });
  }
  return items;
}

const time = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);

/** `list` in the order the app's sidebar shows it: manual order, or newest by creation or last prompt. */
function useSidebarOrdered<W extends { id: string }>(list: W[]): W[] {
  const ids = useMemo(() => new Set(list.map((w) => w.id)), [list]);
  const order = useMemo(() => sidebarOrder(), []);
  const refs = useWorkspaces({
    where: (w) => ids.has(w.id),
    orderBy: (a, b) => {
      if (order?.sort === "manual") {
        const manual = order.manual.find((l) => l.includes(a.id) || l.includes(b.id)) ?? [];
        const ia = manual.indexOf(a.id);
        const ib = manual.indexOf(b.id);
        if (ia !== ib) return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
      }
      const key = (w: typeof a) => (order?.sort === "lastPrompt" ? time(w.lastPromptAt) || time(w.createdAt) : time(w.createdAt));
      return key(b) - key(a) || a.id.localeCompare(b.id);
    },
  });
  return useMemo(() => {
    const byId = new Map(list.map((w) => [w.id, w]));
    const sorted = refs.map((r) => byId.get(r.id)).filter((w): w is W => !!w);
    // Workspaces this client does not know keep the daemon's order, last.
    return [...sorted, ...list.filter((w) => !sorted.includes(w))];
  }, [list, refs]);
}

const baseName =(p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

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

type Theme = PluginSidebarItemProps["theme"];

function AgentName({
  theme,
  title,
  onRename,
}: {
  theme: Theme;
  title: string;
  onRename: (name: string) => Promise<void>;
}) {
  const c = theme.colors;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(title);
  const [saving, setSaving] = useState(false);
  if (!editing) {
    return (
      <Pressable
        accessibilityLabel={`${title} 이름 변경`}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}
        onPress={() => (setText(title), setEditing(true))}
      >
        <Text style={{ color: c.foreground, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>
          {title}
        </Text>
        <Icon name="Pencil" size={12} color={c.foregroundMuted} />
      </Pressable>
    );
  }
  const save = () => {
    const name = text.trim();
    if (!name || name === title) return setEditing(false);
    setSaving(true);
    onRename(name).then(
      () => (setSaving(false), setEditing(false)),
      () => setSaving(false),
    );
  };
  return (
    <TextInput
      autoFocus
      value={text}
      editable={!saving}
      onChangeText={setText}
      onSubmitEditing={save}
      onBlur={() => !saving && setEditing(false)}
      onKeyPress={(e) => e.nativeEvent.key === "Escape" && setEditing(false)}
      selectTextOnFocus
      style={{
        flex: 1,
        color: c.foreground,
        fontSize: 13,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: c.accent,
      }}
    />
  );
}

function MoveAgentsDialog({ initial, theme, close }: { initial: string; theme: Theme; close: () => void }) {
  const c = theme.colors;
  const listSources = useRpc(moveSourcesRpc);
  const prepareTarget = useRpc(moveTargetRpc);
  const startMove = useRpc(moveAgentsRpc);
  const rename = useRpc(renameAgentRpc);
  const sources = useQuery({ queryKey: ["paseo-utils", "move-sources", initial], queryFn: () => listSources({ workspaceId: initial }) });
  const [source, setSource] = useState(initial);
  const [target, setTarget] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  const workspaces = useSidebarOrdered(sources.data?.workspaces ?? []);
  const sourceAgents = useMemo(
    () =>
      (sources.data?.agents ?? [])
        .filter((a) => a.workspaceId === source)
        .map((a) => (titles[a.id] ? { ...a, title: titles[a.id] } : a)),
    [sources.data, source, titles],
  );
  const items = useMemo(() => sourceItems(source, sourceAgents), [source, sourceAgents]);
  const sourceWs = workspaces.find((w) => w.id === source);
  const targetWs = workspaces.find((w) => w.id === target);
  const chosenAgents = sourceAgents.filter((a) => picked.has(a.id));
  const chosenFiles = items.filter((i): i is Extract<Item, { kind: "file" }> => i.kind === "file" && picked.has(i.key));
  const running = chosenAgents.filter((a) => a.status === "running");
  const cwdChanges = targetWs ? chosenAgents.filter((a) => a.cwd.toLowerCase() !== targetWs.cwd.toLowerCase()) : [];
  const ready = !busy && target !== null && picked.size > 0 && (target !== NEW || newTitle.trim() !== "");

  const pickSource = (id: string) => {
    setSource(id);
    setPicked(new Set());
    if (target === id) setTarget(null);
    setArmed(false);
  };
  const toggle = (key: string) => {
    const next = new Set(picked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPicked(next);
    setArmed(false);
  };
  const allPicked = items.length > 0 && items.every((i) => picked.has(i.key));
  const toggleAll = () => (setPicked(allPicked ? new Set() : new Set(items.map((i) => i.key))), setArmed(false));

  const renameAgent = async (agentId: string, name: string) => {
    try {
      await rename({ agentId, name });
      setTitles((t) => ({ ...t, [agentId]: name }));
    } catch (error) {
      showToast(`이름 변경 실패: ${error instanceof Error ? error.message : String(error)}`, true);
      throw error;
    }
  };

  const submit = async () => {
    if (!ready || target === null) return;
    // Agents restart the daemon: ask twice.
    if (chosenAgents.length > 0 && !armed) return setArmed(true);
    setBusy(true);
    try {
      const { workspaceId: targetId } = await prepareTarget(
        target === NEW ? { kind: "new", fromWorkspaceId: source, title: newTitle.trim() } : { kind: "existing", workspaceId: target },
      );
      const from = await layoutWhenKnown(source);
      if (chosenFiles.length > 0) {
        const to = await layoutWhenKnown(targetId);
        for (const file of chosenFiles) {
          to.open({ panelId: "paseo/file", params: { path: file.path } }, { intent: "background" });
          from.close(file.tabId);
        }
      }
      // The agents' tabs would point at agents that left the workspace.
      for (const item of items) {
        if (item.kind === "agent" && item.tabId && picked.has(item.key)) from.close(item.tabId);
      }
      if (chosenAgents.length > 0) {
        await startMove({ agentIds: chosenAgents.map((a) => a.id), targetWorkspaceId: targetId });
        showToast("데몬을 재시작해 에이전트를 옮깁니다. 다시 연결되면 결과 알림이 뜹니다.");
      } else {
        showToast(`파일 탭 ${chosenFiles.length}개를 옮겼습니다.`);
      }
      close();
    } catch (error) {
      showToast(`이동 실패: ${error instanceof Error ? error.message : String(error)}`, true);
      setBusy(false);
      setArmed(false);
    }
  };

  // Older app typings have no fontSize scale.
  const fs = (theme as { fontSize?: { sm?: number; base?: number; lg?: number } }).fontSize;
  const small = fs?.sm ?? 12;
  const body = fs?.base ?? 13;
  const muted = { color: c.foregroundMuted, fontSize: small } as const;
  const row = (selected: boolean) =>
    ({
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: selected ? c.surface2 : "transparent",
    }) as const;
  const card = { borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 4, gap: 1 } as const;
  const Section = ({ icon, title, right }: { icon: string; title: string; right?: React.ReactNode }) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, marginBottom: 4 }}>
      <Icon name={icon} size={14} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: small, fontWeight: "600", flex: 1 }}>{title}</Text>
      {right}
    </View>
  );
  const Check = ({ on }: { on: boolean }) => (
    <Icon name={on ? "SquareCheck" : "Square"} size={16} color={on ? c.accent : c.foregroundMuted} />
  );
  const Radio = ({ on }: { on: boolean }) => (
    <Icon name={on ? "CircleDot" : "Circle"} size={16} color={on ? c.accent : c.foregroundMuted} />
  );
  const statusColor = (s: string) => (s === "running" ? c.statusDanger : s === "idle" ? c.statusSuccess : c.foregroundMuted);

  const workspaceRow = (w: (typeof workspaces)[number], on: boolean, onPress: () => void) => (
    <Pressable key={w.id} style={row(on)} onPress={onPress}>
      <Radio on={on} />
      <Icon name="LayoutGrid" size={14} color={c.foregroundMuted} />
      <Text style={{ color: c.foreground, fontSize: body, flexShrink: 1 }} numberOfLines={1}>
        {w.name}
      </Text>
      <Text style={{ ...muted, flex: 1, textAlign: "right" }} numberOfLines={1}>
        {w.cwd}
      </Text>
    </Pressable>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <Pressable
        accessibilityLabel="닫기"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
        onPress={close}
      />
      <View style={{ flex: 1, alignItems: "center", paddingVertical: 48, paddingHorizontal: 16 }} pointerEvents="box-none">
        <View
          style={{
            width: "100%",
            maxWidth: 760,
            maxHeight: "100%",
            borderRadius: 12,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface0,
            padding: 16,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="ArrowRightLeft" size={18} color={c.foreground} />
            <Text style={{ color: c.foreground, fontSize: fs?.lg ?? 16, fontWeight: "600", flex: 1 }}>워크스페이스 관리</Text>
            <Pressable accessibilityLabel="닫기" onPress={close} hitSlop={8}>
              <Icon name="X" size={16} color={c.foregroundMuted} />
            </Pressable>
          </View>
          {sources.isLoading ? <Text style={{ ...muted, marginTop: 8 }}>불러오는 중…</Text> : null}
          {sources.error ? <Text style={{ color: c.statusDanger, fontSize: small, marginTop: 8 }}>{String(sources.error)}</Text> : null}

          <ScrollView style={{ flexShrink: 1 }}>
            <Section icon="LogOut" title="보낼 워크스페이스" />
            <View style={card}>{workspaces.map((w) => workspaceRow(w, w.id === source, () => pickSource(w.id)))}</View>

            <Section
              icon="ListChecks"
              title={`옮길 항목 (${picked.size}/${items.length})`}
              right={
                items.length > 0 ? (
                  <Pressable onPress={toggleAll} hitSlop={6}>
                    <Text style={{ color: c.accent, fontSize: small }}>{allPicked ? "모두 해제" : "모두 선택"}</Text>
                  </Pressable>
                ) : null
              }
            />
            <View style={card}>
              {items.length === 0 ? <Text style={{ ...muted, padding: 8 }}>옮길 에이전트나 파일 탭이 없습니다.</Text> : null}
              {items.map((item) => {
                const on = picked.has(item.key);
                if (item.kind === "file") {
                  return (
                    <Pressable key={item.key} style={row(on)} onPress={() => toggle(item.key)}>
                      <Check on={on} />
                      <Icon name="FileText" size={14} color={c.foregroundMuted} />
                      <Text style={{ color: c.foreground, fontSize: body }} numberOfLines={1}>
                        {baseName(item.path)}
                      </Text>
                      <Text style={{ ...muted, flex: 1, textAlign: "right" }} numberOfLines={1}>
                        {item.path}
                      </Text>
                    </Pressable>
                  );
                }
                const a = item.agent;
                return (
                  <View key={item.key} style={row(on)}>
                    <Pressable accessibilityLabel={`${a.title} 선택`} onPress={() => toggle(item.key)} hitSlop={6}>
                      <Check on={on} />
                    </Pressable>
                    <Pressable onPress={() => toggle(item.key)} hitSlop={4}>
                      <Icon name="Bot" size={14} color={c.foregroundMuted} />
                    </Pressable>
                    <View style={{ flex: 1, flexDirection: "row", alignItems: "center" }}>
                      <AgentName theme={theme} title={a.title} onRename={(name) => renameAgent(a.id, name)} />
                    </View>
                    {item.tabId === null ? <Text style={muted}>탭 없음</Text> : null}
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusColor(a.status) }} />
                    <Text style={{ fontSize: small, color: statusColor(a.status) }}>{a.status}</Text>
                  </View>
                );
              })}
            </View>
            <Text style={{ ...muted, marginTop: 4 }}>에이전트 이름을 누르면 바로 바꿀 수 있습니다(데몬 재시작 없음).</Text>

            <Section icon="LogIn" title="받을 워크스페이스" />
            <View style={card}>
              <Pressable style={row(target === NEW)} onPress={() => (setTarget(NEW), setArmed(false))}>
                <Radio on={target === NEW} />
                <Icon name="Plus" size={14} color={c.foregroundMuted} />
                <Text style={{ color: c.foreground, fontSize: body }}>새 워크스페이스</Text>
                <Text style={{ ...muted, flex: 1, textAlign: "right" }} numberOfLines={1}>
                  {sourceWs?.cwd ?? ""}
                </Text>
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
                    fontSize: body,
                    marginLeft: 34,
                    marginRight: 8,
                    marginBottom: 4,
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
                .map((w) => workspaceRow(w, w.id === target, () => (setTarget(w.id), setArmed(false))))}
            </View>
          </ScrollView>

          {chosenAgents.length > 0 ? (
            <View
              style={{
                gap: 4,
                marginTop: 10,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.statusDanger,
              }}
            >
              <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                <Icon name="TriangleAlert" size={14} color={c.statusDanger} />
                <Text style={{ color: c.statusDanger, fontSize: small, flex: 1 }}>
                  에이전트를 옮기려면 데몬을 껐다 켭니다. 이 호스트의 모든 에이전트의 진행 중인 턴이 끊깁니다(터미널은 유지).
                </Text>
              </View>
              {running.length > 0 ? (
                <Text style={{ color: c.statusDanger, fontSize: small }}>실행 중: {running.map((a) => a.title).join(", ")}</Text>
              ) : null}
              {cwdChanges.length > 0 ? (
                <Text style={{ color: c.statusWarning, fontSize: small }}>
                  작업 폴더가 바뀝니다({cwdChanges.map((a) => a.title).join(", ")} → {targetWs?.cwd}). Claude 세션 파일은 옛 폴더
                  기준이라 이어서 대화(resume)가 안 될 수 있습니다.
                </Text>
              ) : null}
            </View>
          ) : null}

          <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 8, paddingTop: 12 }}>
            <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>
              {chosenAgents.length > 0 || chosenFiles.length > 0
                ? `에이전트 ${chosenAgents.length} · 파일 ${chosenFiles.length}`
                : ""}
            </Text>
            <Pressable
              onPress={close}
              style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 6, borderWidth: 1, borderColor: c.border }}
            >
              <Text style={{ color: c.foreground, fontSize: body }}>취소</Text>
            </Pressable>
            <Pressable
              disabled={!ready}
              onPress={submit}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 14,
                paddingVertical: 7,
                borderRadius: 6,
                backgroundColor: armed ? c.statusDanger : c.accent,
                opacity: ready ? 1 : 0.4,
              }}
            >
              <Icon name={armed ? "RotateCw" : "ArrowRight"} size={14} color={c.accentForeground} />
              <Text style={{ color: c.accentForeground, fontSize: body, fontWeight: "600" }}>
                {busy ? "옮기는 중…" : armed ? "데몬 재시작하고 이동" : "이동"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
