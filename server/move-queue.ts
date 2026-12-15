import { mkdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import type { MoveLogEntry, MoveQueueEntry } from "../shared/move-agents";
import type { PaseoApi } from "@getpaseo/client";
import { home, moveAgents, moveTarget, readAgents, readWorkspaces, takeMoveResult } from "./move-agents";

const dataDir = path.join(home, "plugin-data", "paseo-utils");
const queueFile = path.join(dataDir, "move-queue.json");
const logFile = path.join(dataDir, "move-log.json");
const LOG_LIMIT = 200;
/** How long a closing move waits for a client to close the agents' old tabs. */
const CLOSE_WAIT_MS = 20_000;

type Notify = (title: string, body: string) => void;

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2));
}

const loadQueue = () => readJson<MoveQueueEntry[]>(queueFile, []);
const saveQueue = (queue: MoveQueueEntry[]) => writeJson(queueFile, queue);
/** Newest first. */
export const loadLog = () => readJson<MoveLogEntry[]>(logFile, []);

/** Serializes queue and log writes. */
let chain: Promise<unknown> = Promise.resolve();
function locked<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => {});
  return next;
}

async function appendLog(level: MoveLogEntry["level"], message: string): Promise<void> {
  const log = await loadLog();
  log.unshift({ at: new Date().toISOString(), level, message });
  await writeJson(logFile, log.slice(0, LOG_LIMIT));
}

export const clearLog = () => locked(() => writeJson(logFile, []));

export const getQueue = async () => ({ queue: await loadQueue(), log: await loadLog() });

export const cancelQueued = (id: string) =>
  locked(async () => {
    const queue = await loadQueue();
    const entry = queue.find((e) => e.id === id);
    // Its tabs may already be closed; the move goes ahead.
    if (!entry || entry.closingSince) return;
    await saveQueue(queue.filter((e) => e !== entry));
    await appendLog("info", `예약 취소: ${entry.agentTitles.join(", ")} → ${entry.targetName}`);
  });

const BUSY = new Set(["running", "initializing"]);

/**
 * Queues a move. Every move goes through the queue: it waits until no agent on the host is
 * working (the move restarts the daemon and would cut their turns), then a client closes the
 * agents' old tabs (closing one archives its agent, which the move undoes), then the daemon restarts.
 */
export async function requestMove(
  input: {
    agentIds: string[];
    sourceWorkspaceId: string;
    targetWorkspaceId?: string;
    newTitle?: string;
    files?: { tabId: string; path: string }[];
  },
  notify: Notify,
): Promise<{ queued: boolean }> {
  if (!input.targetWorkspaceId && !input.newTitle) throw new Error("받을 워크스페이스가 없습니다.");
  const workspaces = await readWorkspaces();
  const agents = await readAgents();
  const name = (id: string) => {
    const w = workspaces.find((x) => x.workspaceId === id);
    return w?.title || w?.displayName || id;
  };
  const entry: MoveQueueEntry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    agentIds: input.agentIds,
    agentTitles: input.agentIds.map((id) => agents.find((a) => a.record.id === id)?.record.title || id.slice(0, 8)),
    sourceWorkspaceId: input.sourceWorkspaceId,
    targetWorkspaceId: input.targetWorkspaceId ?? null,
    newTitle: input.targetWorkspaceId ? undefined : input.newTitle,
    files: input.files,
    sourceName: name(input.sourceWorkspaceId),
    targetName: input.targetWorkspaceId ? name(input.targetWorkspaceId) : `새 워크스페이스 "${input.newTitle}"`,
    createdAt: new Date().toISOString(),
    closingSince: null,
  };
  const busy = agents.some(({ record }) => !record.archivedAt && BUSY.has(record.lastStatus));
  await locked(async () => {
    await saveQueue([...(await loadQueue()), entry]);
    if (busy)
      await appendLog("info", `예약: ${entry.agentTitles.join(", ")} → ${entry.targetName} (작업 중인 에이전트가 모두 끝나면 이동)`);
  });
  await tick(notify);
  return { queued: busy };
}

/** A client closed the old tabs of these moves' agents. */
export const tabsClosed = (ids: string[], notify: Notify) =>
  locked(async () => {
    const queue = await loadQueue();
    await saveQueue(queue.map((e) => (ids.includes(e.id) && e.closingSince ? { ...e, tabsClosed: true } : e)));
  }).then(() => tick(notify));

/** The SDK, from the last RPC: plugins get it only in handlers, and a new target needs it. */
let api: PaseoApi | null = null;
export function setPaseo(paseo: PaseoApi): void {
  api = paseo;
}

let ticking = false;

/**
 * Drops what can no longer move. When no agent on the host is working, asks clients to close the
 * moving agents' tabs, then starts one daemon restart for every move whose tabs are closed or whose
 * wait ran out. A move stops this plugin, so entries leave the queue before it starts.
 */
export async function tick(notify: Notify): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const ready: MoveQueueEntry[] = [];
    await locked(async () => {
      const queue = await loadQueue();
      if (queue.length === 0) return;
      const workspaces = await readWorkspaces();
      const agents = await readAgents();
      const keep: MoveQueueEntry[] = [];
      const busy = agents.some(({ record }) => !record.archivedAt && BUSY.has(record.lastStatus));
      const now = Date.now();
      for (const entry of queue) {
        const problem = (message: string) => {
          notify("에이전트 이동 예약 취소", message);
          return appendLog("error", message);
        };
        if (entry.targetWorkspaceId) {
          const target = workspaces.find((w) => w.workspaceId === entry.targetWorkspaceId);
          if (!target || target.archivedAt) {
            await problem(`대상 워크스페이스(${entry.targetName})가 없어져 취소: ${entry.agentTitles.join(", ")}`);
            continue;
          }
        } else {
          // A new target is created in the source's directory.
          const source = workspaces.find((w) => w.workspaceId === entry.sourceWorkspaceId);
          if (!source || source.archivedAt) {
            await problem(`원본 워크스페이스(${entry.sourceName})가 없어져 새 워크스페이스를 만들 수 없어 취소: ${entry.agentTitles.join(", ")}`);
            continue;
          }
        }
        const ids: string[] = [];
        const titles: string[] = [];
        for (const [i, id] of entry.agentIds.entries()) {
          const record = agents.find((a) => a.record.id === id)?.record;
          const title = entry.agentTitles[i];
          // Closing its tab archives it on purpose; the move unarchives it.
          if (!record || (record.archivedAt && !entry.closingSince)) await problem(`에이전트(${title})가 없어져 이동 취소`);
          else if (record.workspaceId !== entry.sourceWorkspaceId)
            await problem(`에이전트(${title})가 이미 ${entry.sourceName}에 없어 이동 취소`);
          else {
            ids.push(id);
            titles.push(title);
          }
        }
        if (ids.length === 0) continue;
        const next = { ...entry, agentIds: ids, agentTitles: titles };
        if (!next.closingSince) {
          // Waits for every agent on the host, not only these: the move restarts the daemon.
          if (busy) {
            keep.push(next);
            continue;
          }
          if (!next.targetWorkspaceId) {
            // Created only now, when the move runs.
            if (!api) {
              keep.push(next);
              continue;
            }
            try {
              const { workspaceId } = await moveTarget(api, {
                kind: "new",
                fromWorkspaceId: next.sourceWorkspaceId,
                title: next.newTitle ?? "",
              });
              next.targetWorkspaceId = workspaceId;
              await appendLog("info", `새 워크스페이스 생성: ${next.newTitle}`);
            } catch (error) {
              await problem(`새 워크스페이스(${next.newTitle})를 만들지 못해 취소: ${error instanceof Error ? error.message : String(error)}`);
              continue;
            }
          }
          keep.push({ ...next, closingSince: new Date(now).toISOString() });
        } else if (next.tabsClosed || now - Date.parse(next.closingSince) > CLOSE_WAIT_MS) {
          ready.push(next);
        } else {
          keep.push(next);
        }
      }
      await saveQueue(keep);
      for (const entry of ready) await appendLog("info", `이동 시작: ${entry.agentTitles.join(", ")} → ${entry.targetName}`);
    });
    if (ready.length === 0) return;
    try {
      await moveAgents(
        ready.flatMap((e) => e.agentIds.map((agentId) => ({ agentId, targetWorkspaceId: e.targetWorkspaceId as string }))),
      );
    } catch (error) {
      const message = `이동 실패: ${error instanceof Error ? error.message : String(error)}`;
      notify("에이전트 이동 실패", message);
      await locked(() => appendLog("error", message));
    }
  } finally {
    ticking = false;
  }
}

/** Reports the last move's result, then watches the queue. Returns the stop function. */
export function startMoveQueue(notify: Notify): () => void {
  locked(async () => {
    const result = await takeMoveResult();
    if (!result) return;
    if (result.moved.length) await appendLog("info", `이동 완료: ${result.moved.join(", ")}`);
    for (const error of result.errors) await appendLog("error", error);
    notify(
      result.errors.length ? "에이전트 이동 중 문제 발생" : "에이전트 이동 완료",
      [result.moved.length ? `이동: ${result.moved.join(", ")}` : "", ...result.errors].filter(Boolean).join("\n"),
    );
  }).catch((error) => console.error("[move-agents] Failed to report result", error));
  const timer = setInterval(() => {
    tick(notify).catch((error) => console.error("[move-agents] Queue check failed", error));
  }, 3_000);
  return () => clearInterval(timer);
}
