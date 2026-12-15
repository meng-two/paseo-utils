import { type PluginSidebarItemProps, type PluginWorkspaceLayout, useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  type MoveAgent,
  type MoveWorkspace,
  moveAgentsRpc,
  moveCancelRpc,
  moveClearLogRpc,
  moveQueueRpc,
  moveSourcesRpc,
  moveTabsClosedRpc,
  moveTargetRpc,
  renameAgentRpc,
} from "../shared/move-agents";
import { currentWorkspaceId, showToast, sidebarOrder } from "./web";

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

/** `a - b`, with equal infinities as 0. */
const diff = (a: number, b: number) => (a === b ? 0 : a - b);
const time = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);

/** The app's sidebar view key for a project, among the keys it stored. */
function viewKeyOf(keys: string[], w: MoveWorkspace): string | undefined {
  return keys.find((k) => {
    if (k === w.projectKey) return true;
    if (!k.startsWith("[")) return false;
    try {
      return JSON.parse(k)[1] === w.projectId;
    } catch {
      return false;
    }
  });
}

/**
 * `list` in the order the app's sidebar shows it: projects in the dragged order, then by name;
 * inside a project, the dragged order when sorting manually, else newest by creation or last prompt.
 */
function useSidebarOrdered(list: MoveWorkspace[]): MoveWorkspace[] {
  const order = useMemo(() => sidebarOrder(), []);
  const ids = useMemo(() => new Set(list.map((w) => w.id)), [list]);
  // Last prompt times live only in the client's state.
  const lastPrompt = new Map<string, number>();
  const byPrompt = useWorkspaces({ where: (w) => ids.has(w.id), orderBy: ["lastPromptAt", "desc"] });
  byPrompt.forEach((ref, i) => lastPrompt.set(ref.id, i));
  return useMemo(() => {
    const projectKeys = order?.projectOrder ?? [];
    const manualKeys = Object.keys(order?.manual ?? {});
    const projectRank = (w: MoveWorkspace) => {
      const key = viewKeyOf(projectKeys, w);
      return key === undefined ? Infinity : projectKeys.indexOf(key);
    };
    const manualRank = (w: MoveWorkspace) => {
      const key = viewKeyOf(manualKeys, w);
      const i = key === undefined ? -1 : order!.manual[key].indexOf(w.id);
      return i < 0 ? Infinity : i;
    };
    const within = (a: MoveWorkspace, b: MoveWorkspace) => {
      if (order?.sort === "manual") {
        const d = diff(manualRank(a), manualRank(b));
        if (d) return d;
      }
      if (order?.sort === "lastPrompt") {
        const d = diff(lastPrompt.get(a.id) ?? Infinity, lastPrompt.get(b.id) ?? Infinity);
        if (d) return d;
      }
      return time(b.createdAt) - time(a.createdAt) || a.id.localeCompare(b.id);
    };
    return [...list].sort(
      (a, b) =>
        diff(projectRank(a), projectRank(b)) ||
        a.projectName.localeCompare(b.projectName, undefined, { sensitivity: "base", numeric: true }) ||
        a.projectId.localeCompare(b.projectId) ||
        within(a, b),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, order, byPrompt]);
}

const baseName =(p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** The sidebar shortcut row; it also holds the dialog so the dialog can open over any screen. */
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
  useCloseMovedTabs();
  const openHere = () => {
    const id = currentWorkspaceId();
    if (!id) return showToast("워크스페이스를 연 상태에서 사용할 수 있습니다.", true);
    setInitial(id);
  };
  return (
    <>
      <SidebarRow icon="ArrowRightLeft" label="워크스페이스 관리" active={initial !== null} onPress={openHere} />
      {initial === null ? null : (
        <MoveAgentsDialog key={initial} initial={initial} theme={theme} close={() => setInitial(null)} />
      )}
    </>
  );
}

/**
 * When a move is about to restart the daemon, closes its agents' tabs in the workspace they leave,
 * which would otherwise stay as empty agents. Closing archives the agent; the move unarchives it.
 */
function useCloseMovedTabs(): void {
  const fetchQueue = useRpc(moveQueueRpc);
  const ack = useRpc(moveTabsClosedRpc);
  const query = useQuery({
    queryKey: ["paseo-utils", "move-queue"],
    queryFn: () => fetchQueue({}),
    refetchInterval: 2000,
  });
  const done = useMemo(() => new Set<string>(), []);
  useEffect(() => {
    const closing = (query.data?.queue ?? []).filter((e) => e.closingSince && !e.tabsClosed && !done.has(e.id));
    if (closing.length === 0 || !layoutOf) return;
    for (const entry of closing) done.add(entry.id);
    (async () => {
      for (const entry of closing) {
        try {
          // The target may have been created a moment ago.
          if (entry.files?.length && entry.targetWorkspaceId) {
            await moveFileTabs(entry.sourceWorkspaceId, entry.targetWorkspaceId, entry.files);
          }
          const layout = layoutOf!(entry.sourceWorkspaceId);
          for (const tab of layout.get().tabs) {
            if (typeof tab.params.agentId === "string" && entry.agentIds.includes(tab.params.agentId)) layout.close(tab.id);
          }
        } catch (error) {
          // A workspace this client does not show has no tabs to close.
          console.warn("[paseo-utils] Could not close moved tabs", error);
        }
      }
      await ack({ ids: closing.map((e) => e.id) });
    })().catch((error) => console.error("[paseo-utils] move.tabs-closed failed", error));
  }, [query.data, ack, done]);
}

/** Opens file tabs in `to` and closes them in `from`. */
async function moveFileTabs(from: string, to: string, files: { tabId: string; path: string }[]): Promise<void> {
  if (files.length === 0) return;
  const source = await layoutWhenKnown(from);
  const target = await layoutWhenKnown(to);
  for (const file of files) {
    target.open({ panelId: "paseo/file", params: { path: file.path } }, { intent: "background" });
    source.close(file.tabId);
  }
}

interface Option {
  value: string;
  label: string;
  hint: string;
  icon: string;
  /** The project; consecutive options of one group share a header. */
  group: string;
}

/** A closed field that opens a searchable list in place, below it. */
function Dropdown({
  theme,
  value,
  options,
  onChange,
  placeholder,
}: {
  theme: Theme;
  value: string | null;
  options: Option[];
  onChange: (value: string) => void;
  placeholder: string;
}) {
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const current = options.find((o) => o.value === value);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = options.filter((o) => {
    const text = `${o.label} ${o.hint} ${o.group}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const toggleOpen = () => (setSearch(""), setOpen(!open));
  const line = (o: Option | undefined, selected = false) => (
    <>
      <Icon name={o?.icon ?? "LayoutGrid"} size={14} color={selected ? c.accent : c.foregroundMuted} />
      <Text style={{ color: o ? c.foreground : c.foregroundMuted, fontSize: 13, flexShrink: 1 }} numberOfLines={1}>
        {o?.label ?? placeholder}
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1, textAlign: "right" }} numberOfLines={1}>
        {o?.hint ?? ""}
      </Text>
    </>
  );
  return (
    <View style={{ borderWidth: 1, borderColor: open ? c.accent : c.border, borderRadius: 8 }}>
      <Pressable
        accessibilityRole="button"
        style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8 }}
        onPress={toggleOpen}
      >
        {line(current)}
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
      </Pressable>
      {open ? (
        <View style={{ borderTopWidth: 1, borderTopColor: c.border, padding: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
            <Icon name="Search" size={14} color={c.foregroundMuted} />
            <TextInput
              autoFocus
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={() => shown[0] && (onChange(shown[0].value), setOpen(false))}
              onKeyPress={(e) => e.nativeEvent.key === "Escape" && setOpen(false)}
              placeholder="검색 (이름·프로젝트·경로)"
              placeholderTextColor={c.foregroundMuted}
              style={{ flex: 1, color: c.foreground, fontSize: 13, paddingVertical: 4 }}
            />
          </View>
          {shown.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 8 }}>일치하는 워크스페이스가 없습니다.</Text>
          ) : null}
          <ScrollView style={{ maxHeight: 320 }}>
          {shown.map((o, i) => (
            <View key={o.value}>
            {o.group && o.group !== shown[i - 1]?.group ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", paddingHorizontal: 8, paddingTop: 8, paddingBottom: 2 }}>
                {o.group}
              </Text>
            ) : null}
            <Pressable
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 8,
                paddingVertical: 6,
                borderRadius: 6,
                backgroundColor: o.value === value ? c.surface2 : "transparent",
              }}
              onPress={() => (onChange(o.value), setOpen(false))}
            >
              {line(o, o.value === value)}
              <View style={{ width: 14 }}>
                {o.value === value ? <Icon name="Check" size={14} color={c.accent} /> : null}
              </View>
            </Pressable>
            </View>
          ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

function QueueAndLog({ theme }: { theme: Theme }) {
  const c = theme.colors;
  const fetchQueue = useRpc(moveQueueRpc);
  const cancel = useRpc(moveCancelRpc);
  const clear = useRpc(moveClearLogRpc);
  const query = useQuery({
    queryKey: ["paseo-utils", "move-queue"],
    queryFn: () => fetchQueue({}),
    refetchInterval: 5000,
  });
  const queue = query.data?.queue ?? [];
  const log = query.data?.log ?? [];
  const muted = { color: c.foregroundMuted, fontSize: 12 } as const;
  const run = (work: Promise<unknown>) =>
    work.then(
      () => query.refetch(),
      (error: unknown) => showToast(error instanceof Error ? error.message : String(error), true),
    );
  const when = (iso: string) => new Date(iso).toLocaleString();
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, marginBottom: 4 }}>
        <Icon name="Clock" size={14} color={c.foregroundMuted} />
        <Text style={{ ...muted, fontWeight: "600", flex: 1 }}>이동 예약 ({queue.length})</Text>
      </View>
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 4 }}>
        {queue.length === 0 ? <Text style={{ ...muted, padding: 8 }}>예약된 이동이 없습니다.</Text> : null}
        {queue.map((e) => (
          <View key={e.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Icon name="Bot" size={14} color={c.foregroundMuted} />
            <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }} numberOfLines={2}>
              {e.agentTitles.join(", ")} : {e.sourceName} → {e.targetName}
            </Text>
            <Text style={muted}>{when(e.createdAt)}</Text>
            <Pressable accessibilityLabel="예약 취소" hitSlop={6} onPress={() => run(cancel({ id: e.id }))}>
              <Icon name="X" size={14} color={c.foregroundMuted} />
            </Pressable>
          </View>
        ))}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10, marginBottom: 4 }}>
        <Icon name="ScrollText" size={14} color={c.foregroundMuted} />
        <Text style={{ ...muted, fontWeight: "600", flex: 1 }}>기록</Text>
        {log.length > 0 ? (
          <Pressable hitSlop={6} onPress={() => run(clear({}))}>
            <Text style={{ color: c.accent, fontSize: 12 }}>지우기</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 4 }}>
        {log.length === 0 ? <Text style={{ ...muted, padding: 8 }}>기록이 없습니다.</Text> : null}
        {log.slice(0, 30).map((l, i) => (
          <View key={`${l.at}-${i}`} style={{ flexDirection: "row", gap: 8, paddingHorizontal: 10, paddingVertical: 4 }}>
            <Icon
              name={l.level === "error" ? "CircleAlert" : "Info"}
              size={13}
              color={l.level === "error" ? c.statusDanger : c.foregroundMuted}
            />
            <Text style={{ color: l.level === "error" ? c.statusDanger : c.foreground, fontSize: 12, flex: 1 }}>{l.message}</Text>
            <Text style={muted}>{when(l.at)}</Text>
          </View>
        ))}
      </View>
    </>
  );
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
  const cwdChanges = targetWs ? chosenAgents.filter((a) => a.cwd.toLowerCase() !== targetWs.cwd.toLowerCase()) : [];
  const ready = !busy && target !== null && picked.size > 0 && (target !== NEW || newTitle.trim() !== "");

  const pickSource = (id: string) => {
    setSource(id);
    setPicked(new Set());
    if (target === id) setTarget(null);
  };
  const toggle = (key: string) => {
    const next = new Set(picked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPicked(next);
  };
  const allPicked = items.length > 0 && items.every((i) => picked.has(i.key));
  const toggleAll = () => (setPicked(allPicked ? new Set() : new Set(items.map((i) => i.key))));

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
    setBusy(true);
    try {
      if (chosenAgents.length > 0) {
        // A new target and the file tabs wait for the move itself (useCloseMovedTabs).
        const { queued } = await startMove({
          agentIds: chosenAgents.map((a) => a.id),
          sourceWorkspaceId: source,
          ...(target === NEW ? { newTitle: newTitle.trim() } : { targetWorkspaceId: target }),
          files: chosenFiles.map((f) => ({ tabId: f.tabId, path: f.path })),
        });
        showToast(
          queued
            ? "작업 중인 에이전트가 있어 이동을 예약했습니다. 모두 끝나면 자동으로 옮깁니다."
            : "데몬을 재시작해 에이전트를 옮깁니다. 다시 연결되면 결과 알림이 뜹니다.",
        );
      } else {
        // Only file tabs: nothing to wait for.
        const { workspaceId: targetId } = await prepareTarget(
          target === NEW ? { kind: "new", fromWorkspaceId: source, title: newTitle.trim() } : { kind: "existing", workspaceId: target },
        );
        await moveFileTabs(source, targetId, chosenFiles);
        showToast(`파일 탭 ${chosenFiles.length}개를 옮겼습니다.`);
      }
      close();
    } catch (error) {
      showToast(`이동 실패: ${error instanceof Error ? error.message : String(error)}`, true);
      setBusy(false);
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
  const statusColor = (s: string) => (s === "running" ? c.statusDanger : s === "idle" ? c.statusSuccess : c.foregroundMuted);

  // Same-named workspaces of a project get a short id so they can be told apart.
  const names = new Map<string, number>();
  const nameKey = (w: MoveWorkspace) => `${w.projectId}\n${w.name}`;
  for (const w of workspaces) names.set(nameKey(w), (names.get(nameKey(w)) ?? 0) + 1);
  const option = (w: MoveWorkspace): Option => ({
    value: w.id,
    label: (names.get(nameKey(w)) ?? 0) > 1 ? `${w.name} (${w.id.slice(-4)})` : w.name,
    hint: w.cwd,
    icon: "LayoutGrid",
    group: w.projectName,
  });
  const sourceOptions = workspaces.map(option);
  const targetOptions: Option[] = [
    { value: NEW, label: "새 워크스페이스", hint: sourceWs?.cwd ?? "", icon: "Plus", group: "" },
    ...workspaces.filter((w) => w.id !== source).map(option),
  ];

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
            <Dropdown theme={theme} value={source} options={sourceOptions} onChange={pickSource} placeholder="선택" />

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
            <Dropdown
              theme={theme}
              value={target}
              options={targetOptions}
              onChange={setTarget}
              placeholder="받을 워크스페이스 선택"
            />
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
                  marginTop: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: c.border,
                }}
              />
            ) : null}

            <QueueAndLog theme={theme} />
          </ScrollView>

          {chosenAgents.length > 0 ? (
            <View
              style={{
                gap: 4,
                marginTop: 10,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.border,
              }}
            >
              <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                <Icon name="Info" size={14} color={c.foregroundMuted} />
                <Text style={{ color: c.foregroundMuted, fontSize: small, flex: 1 }}>
                  에이전트 이동은 데몬을 재시작합니다. 작업 중인 에이전트가 하나라도 있으면 예약해 두었다가 모두 끝났을 때 옮깁니다.
                </Text>
              </View>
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
                backgroundColor: c.accent,
                opacity: ready ? 1 : 0.4,
              }}
            >
              <Icon name="ArrowRight" size={14} color={c.accentForeground} />
              <Text style={{ color: c.accentForeground, fontSize: body, fontWeight: "600" }}>
                {busy ? "옮기는 중…" : "이동"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
