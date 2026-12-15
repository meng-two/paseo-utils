import { type PluginSidebarItemProps, type PluginWorkspaceLayout, usePaseo, useRpc, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from "react-native";
import {
  type MoveAgent,
  type MoveLogEntry,
  type MoveQueueEntry,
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

const EMPTY_WORKSPACES: MoveWorkspace[] = [];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Applies an opacity to a hex or rgb(a) theme token, falling back when the format is unknown. */
function withAlpha(color: string, alpha: number, fallback: string): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const raw = color.trim();
  const hexAlpha = Math.round(clamped * 255).toString(16).padStart(2, "0");
  if (/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(raw)) {
    return `${raw.slice(0, 7)}${hexAlpha}`;
  }
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    const full = `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
    return `${full}${hexAlpha}`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(raw);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${clamped})`;
  return fallback;
}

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

/** The currently active tab id of `workspaceId`, falling back from focused pane to main pane. */
function activeTabIdOf(workspaceId: string): string | null {
  if (!layoutOf) return null;
  try {
    const state = layoutOf(workspaceId).get();
    return (
      state.focusedTabId ??
      state.panes.find((p) => p.id === state.focusedPaneId)?.activeTabId ??
      state.panes.find((p) => p.kind === "main")?.activeTabId ??
      null
    );
  } catch {
    return null;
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
function viewKeyOf(keys: string[], projectId: string, projectKey?: string): string | undefined {
  return keys.find((k) => {
    if (projectKey && k === projectKey) return true;
    if (!k.startsWith("[")) return false;
    try {
      return JSON.parse(k)[1] === projectId;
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
      const key = viewKeyOf(projectKeys, w.projectId, w.projectKey);
      return key === undefined ? Infinity : projectKeys.indexOf(key);
    };
    const manualRank = (w: MoveWorkspace) => {
      const key = viewKeyOf(manualKeys, w.projectId, w.projectKey);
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

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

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

type Theme = PluginSidebarItemProps["theme"];

interface Option {
  value: string;
  label: string;
  hint: string;
  icon: string;
  /** The project; consecutive options of one group share a header. */
  group: string;
}

type PopupId = "source" | "target" | "project";

interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type ActivePopup = { id: PopupId; anchor: AnchorRect };

function ActiveTabBadge({ theme }: { theme: Theme }) {
  const c = theme.colors;
  return (
    <View
      style={{
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 999,
        backgroundColor: withAlpha(c.accent, 0.14, c.surface2),
      }}
    >
      <Text style={{ color: c.accent, fontSize: 10, fontWeight: "600" }}>현재 탭</Text>
    </View>
  );
}

function OptionLine({ theme, option, placeholder, selected = false }: { theme: Theme; option: Option | undefined; placeholder: string; selected?: boolean }) {
  const c = theme.colors;
  return (
    <>
      <Icon name={option?.icon ?? "LayoutGrid"} size={14} color={selected ? c.accent : c.foregroundMuted} />
      <Text
        style={{
          color: option ? c.foreground : c.foregroundMuted,
          fontSize: 13,
          fontWeight: selected ? "600" : "400",
          flexShrink: 1,
        }}
        numberOfLines={1}
      >
        {option?.label ?? placeholder}
      </Text>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1, textAlign: "right" }} numberOfLines={1}>
        {option?.hint ?? ""}
      </Text>
    </>
  );
}

/** A closed field that opens a searchable list as a floating popup overlay inside the dialog modal. */
function Dropdown({
  theme,
  value,
  options,
  placeholder,
  isOpen,
  onOpen,
  backgroundColor,
}: {
  theme: Theme;
  value: string | null;
  options: Option[];
  placeholder: string;
  isOpen: boolean;
  onOpen: (anchor: AnchorRect) => void;
  backgroundColor?: string;
}) {
  const c = theme.colors;
  const triggerRef = useRef<View>(null);
  const current = options.find((o) => o.value === value);

  const handlePress = () => {
    if (triggerRef.current) triggerRef.current.measureInWindow((x, y, width, height) => onOpen({ x, y, width, height }));
    else onOpen({ x: 0, y: 0, width: 320, height: 36 });
  };

  return (
    <View
      ref={triggerRef}
      collapsable={false}
      style={{
        borderWidth: 1,
        borderColor: isOpen ? c.accent : c.border,
        borderRadius: 8,
        backgroundColor: backgroundColor ?? c.surface1,
      }}
    >
      <Pressable
        accessibilityRole="button"
        style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8 }}
        onPress={handlePress}
      >
        <OptionLine theme={theme} option={current} placeholder={placeholder} />
        <Icon name={isOpen ? "ChevronUp" : "ChevronDown"} size={14} color={isOpen ? c.accent : c.foregroundMuted} />
      </Pressable>
    </View>
  );
}

/** Floating overlay layer for the currently open Dropdown, rendered at Modal root level. */
function DropdownPopupOverlay({
  anchor,
  options,
  value,
  onChange,
  searchPlaceholder,
  emptyText,
  theme,
  onClose,
}: {
  anchor: AnchorRect;
  options: Option[];
  value: string | null;
  onChange: (value: string) => void;
  searchPlaceholder: string;
  emptyText: string;
  theme: Theme;
  onClose: () => void;
}) {
  const c = theme.colors;
  const { width: winW, height: winH } = useWindowDimensions();
  const openedSize = useRef({ winW, winH });
  useEffect(() => {
    if (openedSize.current.winW !== winW || openedSize.current.winH !== winH) onClose();
  }, [winW, winH, onClose]);

  const [search, setSearch] = useState("");
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = options.filter((o) => {
    const text = `${o.label} ${o.hint} ${o.group}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });

  const gap = 4;
  const margin = 12;
  const spaceBelow = winH - (anchor.y + anchor.height + gap);
  const spaceAbove = anchor.y - gap;
  const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
  const available = Math.max(120, openAbove ? spaceAbove : spaceBelow);
  const maxPopupHeight = Math.max(120, Math.min(360, available - margin));
  const maxListHeight = Math.max(72, Math.min(300, maxPopupHeight - 52));
  const popupWidth = Math.min(Math.max(220, anchor.width), Math.max(0, winW - 16));
  const left = Math.max(8, Math.min(anchor.x, winW - popupWidth - 8));
  const selectedBg = withAlpha(c.accent, 0.16, c.surface2);

  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} pointerEvents="box-none">
      <Pressable
        accessibilityLabel="목록 닫기"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        onPress={onClose}
      />
      <View
        style={{
          position: "absolute",
          left,
          width: popupWidth,
          maxHeight: maxPopupHeight,
          ...(openAbove ? { bottom: winH - anchor.y + gap } : { top: anchor.y + anchor.height + gap }),
          backgroundColor: c.surface1,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 10,
          padding: 6,
          shadowColor: "#000",
          shadowOpacity: 0.28,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: 6 },
          elevation: 12,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 8,
            paddingVertical: 4,
            marginBottom: 4,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface0,
          }}
        >
          <Icon name="Search" size={14} color={c.foregroundMuted} />
          <TextInput
            autoFocus
            value={search}
            onChangeText={setSearch}
            onSubmitEditing={() => shown[0] && (onChange(shown[0].value), onClose())}
            placeholder={searchPlaceholder}
            placeholderTextColor={c.foregroundMuted}
            style={{ flex: 1, color: c.foreground, fontSize: 13, paddingVertical: 3 }}
          />
          {search ? (
            <Pressable accessibilityLabel="검색어 지우기" onPress={() => setSearch("")} hitSlop={6}>
              <Icon name="X" size={12} color={c.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
        {shown.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12, padding: 8 }}>{emptyText}</Text>
        ) : (
          <ScrollView style={{ maxHeight: maxListHeight }} keyboardShouldPersistTaps="handled">
            {shown.map((o, i) => {
              const selected = o.value === value;
              return (
                <View key={o.value}>
                  {o.group && o.group !== shown[i - 1]?.group ? (
                    <Text
                      style={{
                        color: c.foregroundMuted,
                        fontSize: 11,
                        fontWeight: "600",
                        paddingHorizontal: 8,
                        paddingTop: i === 0 ? 4 : 8,
                        paddingBottom: 2,
                      }}
                    >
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
                      backgroundColor: selected ? selectedBg : "transparent",
                    }}
                    onPress={() => (onChange(o.value), onClose())}
                  >
                    <OptionLine theme={theme} option={o} placeholder="" selected={selected} />
                    <View style={{ width: 14 }}>
                      {selected ? <Icon name="Check" size={14} color={c.accent} /> : null}
                    </View>
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

function MoveQueueSection({
  theme,
  queue,
  onCancel,
}: {
  theme: Theme;
  queue: MoveQueueEntry[];
  onCancel: (id: string) => void;
}) {
  if (queue.length === 0) return null;
  const c = theme.colors;
  const muted = { color: c.foregroundMuted, fontSize: 12 } as const;
  const when = (iso: string) => new Date(iso).toLocaleString();
  return (
    <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 14, marginBottom: 6 }}>
        <Icon name="Clock" size={14} color={c.foregroundMuted} />
        <Text style={{ ...muted, fontWeight: "600", flex: 1 }}>이동 예약 ({queue.length})</Text>
      </View>
      <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface1, padding: 4 }}>
        {queue.map((e) => (
          <View key={e.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 6 }}>
            <Icon name="Bot" size={14} color={c.foregroundMuted} />
            <Text style={{ color: c.foreground, fontSize: 13, flex: 1 }} numberOfLines={2}>
              {e.agentTitles.join(", ")} : {e.sourceName} → {e.targetName}
            </Text>
            <Text style={muted}>{when(e.createdAt)}</Text>
            <Pressable accessibilityLabel="예약 취소" hitSlop={6} onPress={() => onCancel(e.id)}>
              <Icon name="X" size={14} color={c.foregroundMuted} />
            </Pressable>
          </View>
        ))}
      </View>
    </>
  );
}

function ErrorLogOverlay({
  theme,
  errors,
  onClear,
  onClose,
}: {
  theme: Theme;
  errors: MoveLogEntry[];
  onClear: () => void;
  onClose: () => void;
}) {
  const c = theme.colors;
  const when = (iso: string) => new Date(iso).toLocaleString();
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} pointerEvents="box-none">
      <Pressable
        accessibilityLabel="오류 기록 닫기"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.35)" }}
        onPress={onClose}
      />
      <View
        style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 64, paddingHorizontal: 20 }}
        pointerEvents="box-none"
      >
        <View
          style={{
            width: "100%",
            maxWidth: 560,
            maxHeight: "100%",
            borderRadius: 12,
            borderWidth: 1,
            borderColor: withAlpha(c.statusDanger, 0.45, c.border),
            backgroundColor: c.surface0,
            padding: 16,
            gap: 10,
            shadowColor: "#000",
            shadowOpacity: 0.32,
            shadowRadius: 18,
            shadowOffset: { width: 0, height: 8 },
            elevation: 14,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Icon name="CircleAlert" size={16} color={c.statusDanger} />
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600", flex: 1 }}>
              오류 기록 ({errors.length})
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={onClear}
              hitSlop={6}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: c.border,
                backgroundColor: c.surface1,
              }}
            >
              <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>지우기</Text>
            </Pressable>
            <Pressable accessibilityLabel="오류 기록 닫기" onPress={onClose} hitSlop={8}>
              <Icon name="X" size={16} color={c.foregroundMuted} />
            </Pressable>
          </View>
          <ScrollView style={{ flexShrink: 1 }}>
            <View style={{ gap: 6 }}>
              {errors.map((l, i) => (
                <View
                  key={`${l.at}-${i}`}
                  style={{
                    flexDirection: "row",
                    alignItems: "flex-start",
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: withAlpha(c.statusDanger, 0.25, c.border),
                    backgroundColor: withAlpha(c.statusDanger, 0.08, c.surface1),
                  }}
                >
                  <Icon name="CircleAlert" size={14} color={c.statusDanger} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: c.foreground, fontSize: 12 }}>{l.message}</Text>
                    <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{when(l.at)}</Text>
                  </View>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>
      </View>
    </View>
  );
}

function AgentNameEditor({
  theme,
  title,
  onEndEdit,
  onRename,
}: {
  theme: Theme;
  title: string;
  onEndEdit: () => void;
  onRename: (name: string) => Promise<void>;
}) {
  const c = theme.colors;
  const [text, setText] = useState(title);
  const [saving, setSaving] = useState(false);
  const save = () => {
    const name = text.trim();
    if (!name || name === title) return onEndEdit();
    setSaving(true);
    onRename(name).then(
      () => (setSaving(false), onEndEdit()),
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
      onBlur={() => !saving && onEndEdit()}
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
        backgroundColor: c.surface0,
      }}
    />
  );
}

function MoveAgentsDialog({ initial, theme, close }: { initial: string; theme: Theme; close: () => void }) {
  const c = theme.colors;
  const paseo = usePaseo();
  const listSources = useRpc(moveSourcesRpc);
  const prepareTarget = useRpc(moveTargetRpc);
  const startMove = useRpc(moveAgentsRpc);
  const rename = useRpc(renameAgentRpc);
  const fetchQueue = useRpc(moveQueueRpc);
  const cancelQueued = useRpc(moveCancelRpc);
  const clearErrorLog = useRpc(moveClearLogRpc);

  const sources = useQuery({
    queryKey: ["paseo-utils", "move-sources", initial],
    queryFn: () => listSources({ workspaceId: initial }),
  });
  const projectsQuery = useQuery({
    queryKey: ["paseo-utils", "projects"],
    queryFn: () => paseo.projects.list(),
  });
  const queueQuery = useQuery({
    queryKey: ["paseo-utils", "move-queue"],
    queryFn: () => fetchQueue({}),
    refetchInterval: 5000,
  });

  const [source, setSource] = useState(initial);
  const [targetMode, setTargetMode] = useState<"existing" | "new">("existing");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [newProjectId, setNewProjectId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [activePopup, setActivePopup] = useState<ActivePopup | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);

  const userTouchedPick = useRef(false);
  const autoPickedFor = useRef<string | null>(null);

  const order = useMemo(() => sidebarOrder(), []);
  const workspaces = useSidebarOrdered(sources.data?.workspaces ?? EMPTY_WORKSPACES);
  const projects = useMemo(() => {
    const list = projectsQuery.data?.projects ?? [];
    const projectKeys = order?.projectOrder ?? [];
    const rank = (p: (typeof list)[number]) => {
      const key = viewKeyOf(projectKeys, p.projectId, p.projectKey);
      return key === undefined ? Infinity : projectKeys.indexOf(key);
    };
    const label = (p: (typeof list)[number]) => p.projectCustomName || p.projectDisplayName || p.projectId;
    return [...list].sort(
      (a, b) =>
        diff(rank(a), rank(b)) ||
        label(a).localeCompare(label(b), undefined, { sensitivity: "base", numeric: true }) ||
        a.projectId.localeCompare(b.projectId),
    );
  }, [projectsQuery.data, order]);

  const sourceAgents = useMemo(
    () =>
      (sources.data?.agents ?? [])
        .filter((a) => a.workspaceId === source)
        .map((a) => (titles[a.id] ? { ...a, title: titles[a.id] } : a)),
    [sources.data, source, titles],
  );
  const activeTabId = useMemo(() => activeTabIdOf(source), [source]);
  const items = useMemo(() => sourceItems(source, sourceAgents), [source, sourceAgents]);
  const sourceWs = workspaces.find((w) => w.id === source);
  const targetWs = workspaces.find((w) => w.id === targetId);
  const effectiveNewProjectId = newProjectId ?? sourceWs?.projectId ?? null;
  const selectedNewProject = projects.find((p) => p.projectId === effectiveNewProjectId);

  // Auto-select the source workspace's active tab once available, unless the user already toggled selection.
  useEffect(() => {
    if (userTouchedPick.current || autoPickedFor.current === source) return;
    if (!activeTabId) {
      autoPickedFor.current = source;
      return;
    }
    const match = items.find((i) => i.tabId === activeTabId);
    if (match) {
      setPicked(new Set([match.key]));
      autoPickedFor.current = source;
    } else if (!sources.isFetching) {
      autoPickedFor.current = source;
    }
  }, [source, activeTabId, items, sources.isFetching]);

  const queue = queueQuery.data?.queue ?? [];
  const errors = useMemo(
    () => (queueQuery.data?.log ?? []).filter((l) => l.level === "error"),
    [queueQuery.data],
  );
  useEffect(() => {
    if (errors.length === 0 && showErrors) setShowErrors(false);
  }, [errors.length, showErrors]);

  const chosenAgents = sourceAgents.filter((a) => picked.has(a.id));
  const chosenFiles = items.filter((i): i is Extract<Item, { kind: "file" }> => i.kind === "file" && picked.has(i.key));
  const targetCwd =
    targetMode === "existing"
      ? targetWs?.cwd ?? null
      : effectiveNewProjectId && sourceWs && effectiveNewProjectId === sourceWs.projectId
        ? sourceWs.cwd
        : selectedNewProject?.projectRootPath ?? null;
  const cwdChanges = targetCwd ? chosenAgents.filter((a) => a.cwd.toLowerCase() !== targetCwd.toLowerCase()) : [];
  const ready =
    !busy &&
    picked.size > 0 &&
    (targetMode === "existing" ? targetId !== null : newTitle.trim() !== "" && Boolean(effectiveNewProjectId));

  const closePopup = useCallback(() => setActivePopup(null), []);
  const openPopup = (id: PopupId) => (anchor: AnchorRect) =>
    setActivePopup((prev) => (prev?.id === id ? null : { id, anchor }));

  const pickSource = (id: string) => {
    setActivePopup(null);
    setEditingAgentId(null);
    if (id === source) return;
    userTouchedPick.current = false;
    autoPickedFor.current = null;
    setSource(id);
    setPicked(new Set());
    setNewProjectId(null);
    if (targetId === id) setTargetId(null);
  };
  const toggle = (key: string) => {
    userTouchedPick.current = true;
    const next = new Set(picked);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPicked(next);
  };
  const allPicked = items.length > 0 && items.every((i) => picked.has(i.key));
  const toggleAll = () => {
    userTouchedPick.current = true;
    setPicked(allPicked ? new Set() : new Set(items.map((i) => i.key)));
  };

  const renameAgent = async (agentId: string, name: string) => {
    try {
      await rename({ agentId, name });
      setTitles((t) => ({ ...t, [agentId]: name }));
    } catch (error) {
      showToast(`이름 변경 실패: ${error instanceof Error ? error.message : String(error)}`, true);
      throw error;
    }
  };

  const runQueueAction = (work: Promise<unknown>, after?: () => void) =>
    work.then(
      () => {
        void queueQuery.refetch();
        after?.();
      },
      (error: unknown) => showToast(error instanceof Error ? error.message : String(error), true),
    );

  const submit = async () => {
    if (!ready) return;
    setActivePopup(null);
    setBusy(true);
    try {
      if (chosenAgents.length > 0) {
        // A new target and the file tabs wait for the move itself (useCloseMovedTabs).
        const { queued } = await startMove({
          agentIds: chosenAgents.map((a) => a.id),
          sourceWorkspaceId: source,
          ...(targetMode === "new"
            ? { newTitle: newTitle.trim(), newProjectId: effectiveNewProjectId ?? undefined }
            : { targetWorkspaceId: targetId! }),
          files: chosenFiles.map((f) => ({ tabId: f.tabId, path: f.path })),
        });
        showToast(
          queued
            ? "작업 중인 에이전트가 있어 이동을 예약했습니다. 모두 끝나면 자동으로 옮깁니다."
            : "데몬을 재시작해 에이전트를 옮깁니다. 다시 연결되면 결과 알림이 뜹니다.",
        );
      } else {
        // Only file tabs: nothing to wait for.
        const { workspaceId: targetWorkspaceId } = await prepareTarget(
          targetMode === "new"
            ? {
                kind: "new",
                fromWorkspaceId: source,
                projectId: effectiveNewProjectId ?? undefined,
                title: newTitle.trim(),
              }
            : { kind: "existing", workspaceId: targetId! },
        );
        await moveFileTabs(source, targetWorkspaceId, chosenFiles);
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
  const selectedBg = withAlpha(c.accent, 0.16, c.surface2);
  const selectedBorder = withAlpha(c.accent, 0.45, c.accent);
  const row = (selected: boolean) =>
    ({
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: selected ? selectedBorder : "transparent",
      backgroundColor: selected ? selectedBg : "transparent",
    }) as const;
  const card = {
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 8,
    backgroundColor: c.surface1,
    padding: 5,
    gap: 3,
  } as const;
  const Section = ({ icon, title, right }: { icon: string; title: string; right?: React.ReactNode }) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 14, marginBottom: 6 }}>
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
  const { sourceOptions, targetOptions } = useMemo(() => {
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
    return {
      sourceOptions: workspaces.map(option),
      targetOptions: workspaces.filter((w) => w.id !== source).map(option),
    };
  }, [workspaces, source]);

  const projectOptions = useMemo<Option[]>(() => {
    const opts: Option[] = projects.map((p) => ({
      value: p.projectId,
      label: p.projectCustomName || p.projectDisplayName || p.projectId,
      hint: p.projectRootPath,
      icon: "Folder",
      group: "",
    }));
    if (sourceWs?.projectId && !opts.some((o) => o.value === sourceWs.projectId)) {
      opts.unshift({
        value: sourceWs.projectId,
        label: sourceWs.projectName || sourceWs.projectId,
        hint: sourceWs.cwd,
        icon: "Folder",
        group: "",
      });
    }
    return opts;
  }, [projects, sourceWs]);

  const popupConfig = (() => {
    if (!activePopup) return null;
    if (activePopup.id === "source") {
      return {
        id: activePopup.id,
        anchor: activePopup.anchor,
        options: sourceOptions,
        value: source,
        onChange: pickSource,
        searchPlaceholder: "검색 (이름·프로젝트·경로)",
        emptyText: "일치하는 워크스페이스가 없습니다.",
      };
    }
    if (activePopup.id === "target" && targetMode === "existing") {
      return {
        id: activePopup.id,
        anchor: activePopup.anchor,
        options: targetOptions,
        value: targetId,
        onChange: setTargetId,
        searchPlaceholder: "검색 (이름·프로젝트·경로)",
        emptyText: "일치하는 워크스페이스가 없습니다.",
      };
    }
    if (activePopup.id === "project" && targetMode === "new") {
      return {
        id: activePopup.id,
        anchor: activePopup.anchor,
        options: projectOptions,
        value: effectiveNewProjectId,
        onChange: setNewProjectId,
        searchPlaceholder: "프로젝트 검색 (이름·경로)",
        emptyText: "일치하는 프로젝트가 없습니다.",
      };
    }
    return null;
  })();

  const handleRequestClose = () => {
    if (popupConfig) return setActivePopup(null);
    if (showErrors) return setShowErrors(false);
    if (editingAgentId) return setEditingAgentId(null);
    close();
  };

  const segmentStyle = (active: boolean) =>
    ({
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingVertical: 6,
      paddingHorizontal: 10,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: active ? selectedBorder : "transparent",
      backgroundColor: active ? selectedBg : "transparent",
    }) as const;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={handleRequestClose}>
      <Pressable
        accessibilityLabel="닫기"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.45)" }}
        onPress={handleRequestClose}
      />
      <View style={{ flex: 1, alignItems: "center", paddingVertical: 44, paddingHorizontal: 16 }} pointerEvents="box-none">
          <View
            style={{
              width: "100%",
              maxWidth: 760,
              maxHeight: "100%",
              borderRadius: 12,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: c.surface0,
              padding: 18,
              shadowColor: "#000",
              shadowOpacity: 0.3,
              shadowRadius: 18,
              shadowOffset: { width: 0, height: 8 },
              elevation: 10,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingBottom: 10,
                borderBottomWidth: 1,
                borderBottomColor: c.border,
              }}
            >
              <Icon name="ArrowRightLeft" size={18} color={c.foreground} />
              <Text style={{ color: c.foreground, fontSize: fs?.lg ?? 16, fontWeight: "600", flex: 1 }}>워크스페이스 관리</Text>
              {errors.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`오류 기록 ${errors.length}건 보기`}
                  onPress={() => (setActivePopup(null), setShowErrors((v) => !v))}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: withAlpha(c.statusDanger, 0.45, c.statusDanger),
                    backgroundColor: withAlpha(c.statusDanger, 0.14, c.surface2),
                  }}
                >
                  <Icon name="CircleAlert" size={13} color={c.statusDanger} />
                  <Text style={{ color: c.statusDanger, fontSize: small, fontWeight: "600" }}>
                    오류 기록 ({errors.length})
                  </Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityLabel="닫기" onPress={close} hitSlop={8}>
                <Icon name="X" size={16} color={c.foregroundMuted} />
              </Pressable>
            </View>
            {sources.isLoading ? <Text style={{ ...muted, marginTop: 8 }}>불러오는 중…</Text> : null}
            {sources.error ? (
              <Text style={{ color: c.statusDanger, fontSize: small, marginTop: 8 }}>{String(sources.error)}</Text>
            ) : null}

            <ScrollView
              style={{ flexShrink: 1 }}
              contentContainerStyle={{ paddingBottom: 4 }}
              scrollEventThrottle={16}
              onScrollBeginDrag={closePopup}
              onScroll={popupConfig ? closePopup : undefined}
            >
              <Section icon="LogOut" title="보낼 워크스페이스" />
              <Dropdown
                theme={theme}
                value={source}
                options={sourceOptions}
                placeholder="보낼 워크스페이스 선택"
                isOpen={popupConfig?.id === "source"}
                onOpen={openPopup("source")}
              />

              <Section
                icon="ListChecks"
                title={`옮길 항목 (${picked.size}/${items.length})`}
                right={
                  items.length > 0 ? (
                    <Pressable onPress={toggleAll} hitSlop={6}>
                      <Text style={{ color: c.accent, fontSize: small, fontWeight: "600" }}>
                        {allPicked ? "모두 해제" : "모두 선택"}
                      </Text>
                    </Pressable>
                  ) : null
                }
              />
              <View style={card}>
                {items.length === 0 ? <Text style={{ ...muted, padding: 8 }}>옮길 에이전트나 파일 탭이 없습니다.</Text> : null}
                {items.map((item) => {
                  const on = picked.has(item.key);
                  const isCurrentTab = activeTabId !== null && item.tabId === activeTabId;
                  if (item.kind === "file") {
                    return (
                      <Pressable key={item.key} style={row(on)} onPress={() => toggle(item.key)}>
                        <Check on={on} />
                        <Icon name="FileText" size={14} color={on ? c.accent : c.foregroundMuted} />
                        <Text
                          style={{ color: c.foreground, fontSize: body, fontWeight: on ? "600" : "400" }}
                          numberOfLines={1}
                        >
                          {baseName(item.path)}
                        </Text>
                        {isCurrentTab ? <ActiveTabBadge theme={theme} /> : null}
                        <Text style={{ ...muted, flex: 1, textAlign: "right" }} numberOfLines={1}>
                          {item.path}
                        </Text>
                      </Pressable>
                    );
                  }
                  const a = item.agent;
                  const isEditing = editingAgentId === a.id;
                  if (isEditing) {
                    return (
                      <View key={item.key} style={row(on)}>
                        <Pressable
                          accessibilityLabel={`${a.title} 선택`}
                          style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                          onPress={() => toggle(item.key)}
                          hitSlop={4}
                        >
                          <Check on={on} />
                          <Icon name="Bot" size={14} color={on ? c.accent : c.foregroundMuted} />
                        </Pressable>
                        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <AgentNameEditor
                            theme={theme}
                            title={a.title}
                            onEndEdit={() => setEditingAgentId((cur) => (cur === a.id ? null : cur))}
                            onRename={(name) => renameAgent(a.id, name)}
                          />
                          {isCurrentTab ? <ActiveTabBadge theme={theme} /> : null}
                        </View>
                        {item.tabId === null ? <Text style={muted}>탭 없음</Text> : null}
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusColor(a.status) }} />
                        <Text style={{ fontSize: small, color: statusColor(a.status) }}>{a.status}</Text>
                      </View>
                    );
                  }
                  return (
                    <View key={item.key} style={row(on)}>
                      <Pressable
                        accessibilityLabel={`${a.title} 선택`}
                        style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 }}
                        onPress={() => toggle(item.key)}
                      >
                        <Check on={on} />
                        <Icon name="Bot" size={14} color={on ? c.accent : c.foregroundMuted} />
                        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <Text
                            style={{ color: c.foreground, fontSize: body, fontWeight: on ? "600" : "400", flexShrink: 1 }}
                            numberOfLines={1}
                          >
                            {a.title}
                          </Text>
                          {isCurrentTab ? <ActiveTabBadge theme={theme} /> : null}
                        </View>
                        {item.tabId === null ? <Text style={muted}>탭 없음</Text> : null}
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusColor(a.status) }} />
                        <Text style={{ fontSize: small, color: statusColor(a.status) }}>{a.status}</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${a.title} 이름 변경`}
                        onPress={() => setEditingAgentId(a.id)}
                        hitSlop={4}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 4,
                          borderRadius: 5,
                          borderWidth: 1,
                          borderColor: c.border,
                          backgroundColor: c.surface0,
                        }}
                      >
                        <Icon name="Pencil" size={12} color={c.foregroundMuted} />
                      </Pressable>
                    </View>
                  );
                })}
              </View>
              <Text style={{ ...muted, marginTop: 5 }}>연필 버튼을 누르면 에이전트 이름을 바로 바꿀 수 있습니다(데몬 재시작 없음).</Text>

              <Section icon="LogIn" title="받을 워크스페이스" />
              <View style={{ gap: 8 }}>
                <View
                  style={{
                    flexDirection: "row",
                    gap: 4,
                    padding: 3,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: c.border,
                    backgroundColor: c.surface1,
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    style={segmentStyle(targetMode === "existing")}
                    onPress={() => (setActivePopup(null), setTargetMode("existing"))}
                  >
                    <Icon name="LayoutGrid" size={13} color={targetMode === "existing" ? c.accent : c.foregroundMuted} />
                    <Text
                      style={{
                        color: targetMode === "existing" ? c.foreground : c.foregroundMuted,
                        fontSize: small,
                        fontWeight: targetMode === "existing" ? "600" : "400",
                      }}
                    >
                      기존 워크스페이스
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    style={segmentStyle(targetMode === "new")}
                    onPress={() => (setActivePopup(null), setTargetMode("new"))}
                  >
                    <Icon name="Plus" size={13} color={targetMode === "new" ? c.accent : c.foregroundMuted} />
                    <Text
                      style={{
                        color: targetMode === "new" ? c.foreground : c.foregroundMuted,
                        fontSize: small,
                        fontWeight: targetMode === "new" ? "600" : "400",
                      }}
                    >
                      새 워크스페이스
                    </Text>
                  </Pressable>
                </View>

                {targetMode === "existing" ? (
                  <Dropdown
                    theme={theme}
                    value={targetId}
                    options={targetOptions}
                    placeholder="받을 워크스페이스 선택"
                    isOpen={popupConfig?.id === "target"}
                    onOpen={openPopup("target")}
                  />
                ) : (
                  <View
                    style={{
                      borderWidth: 1,
                      borderColor: c.border,
                      borderRadius: 8,
                      backgroundColor: c.surface1,
                      padding: 10,
                      gap: 8,
                    }}
                  >
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: small, fontWeight: "600" }}>프로젝트</Text>
                      <Dropdown
                        theme={theme}
                        value={effectiveNewProjectId}
                        options={projectOptions}
                        placeholder={projectsQuery.isLoading ? "프로젝트 불러오는 중…" : "프로젝트 선택"}
                        isOpen={popupConfig?.id === "project"}
                        onOpen={openPopup("project")}
                        backgroundColor={c.surface0}
                      />
                      {projectsQuery.error ? (
                        <Text style={{ color: c.statusDanger, fontSize: small }}>
                          프로젝트 목록을 불러오지 못했습니다:{" "}
                          {projectsQuery.error instanceof Error
                            ? projectsQuery.error.message
                            : String(projectsQuery.error)}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ gap: 4 }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: small, fontWeight: "600" }}>
                        새 워크스페이스 이름
                      </Text>
                      <TextInput
                        value={newTitle}
                        onChangeText={setNewTitle}
                        placeholder="새 워크스페이스 이름 입력"
                        placeholderTextColor={c.foregroundMuted}
                        style={{
                          color: c.foreground,
                          fontSize: body,
                          paddingHorizontal: 10,
                          paddingVertical: 8,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: c.border,
                          backgroundColor: c.surface0,
                        }}
                      />
                    </View>
                  </View>
                )}
              </View>

              <MoveQueueSection
                theme={theme}
                queue={queue}
                onCancel={(id) => void runQueueAction(cancelQueued({ id }))}
              />
            </ScrollView>

            {chosenAgents.length > 0 ? (
              <View
                style={{
                  gap: 6,
                  marginTop: 12,
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: cwdChanges.length > 0 ? withAlpha(c.statusWarning, 0.45, c.border) : c.border,
                  backgroundColor: c.surface1,
                }}
              >
                <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                  <Icon name="Info" size={14} color={c.foregroundMuted} />
                  <Text style={{ color: c.foregroundMuted, fontSize: small, flex: 1 }}>
                    에이전트 이동은 데몬을 재시작합니다. 작업 중인 에이전트가 하나라도 있으면 예약해 두었다가 모두 끝났을 때
                    옮깁니다.
                  </Text>
                </View>
                {cwdChanges.length > 0 ? (
                  <Text style={{ color: c.statusWarning, fontSize: small }}>
                    작업 폴더가 바뀝니다({cwdChanges.map((a) => a.title).join(", ")} → {targetCwd}). Claude 세션 파일은 옛
                    폴더 기준이라 이어서 대화(resume)가 안 될 수 있습니다.
                  </Text>
                ) : null}
              </View>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                justifyContent: "flex-end",
                alignItems: "center",
                gap: 8,
                marginTop: 14,
                paddingTop: 12,
                borderTopWidth: 1,
                borderTopColor: c.border,
              }}
            >
              <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>
                {chosenAgents.length > 0 || chosenFiles.length > 0
                  ? `에이전트 ${chosenAgents.length} · 파일 ${chosenFiles.length}`
                  : ""}
              </Text>
              <Pressable
                onPress={close}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 7,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: c.border,
                  backgroundColor: c.surface1,
                }}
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
                  borderRadius: 7,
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

      {popupConfig ? (
        <DropdownPopupOverlay
          key={popupConfig.id}
          anchor={popupConfig.anchor}
          options={popupConfig.options}
          value={popupConfig.value}
          onChange={popupConfig.onChange}
          searchPlaceholder={popupConfig.searchPlaceholder}
          emptyText={popupConfig.emptyText}
          theme={theme}
          onClose={closePopup}
        />
      ) : null}

      {showErrors && errors.length > 0 ? (
        <ErrorLogOverlay
          theme={theme}
          errors={errors}
          onClear={() => void runQueueAction(clearErrorLog({}), () => setShowErrors(false))}
          onClose={() => setShowErrors(false)}
        />
      ) : null}
    </Modal>
  );
}
