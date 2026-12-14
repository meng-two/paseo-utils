import { mkdir, readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { MoveLogEntry, MoveQueueEntry } from "../shared/move-agents";
import { home, moveAgents, readAgents, readWorkspaces, takeMoveResult } from "./move-agents";

const dataDir = path.join(home, "plugin-data", "paseo-utils");
const queueFile = path.join(dataDir, "move-queue.json");
const logFile = path.join(dataDir, "move-log.json");
const LOG_LIMIT = 200;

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
    if (!entry) return;
    await saveQueue(queue.filter((e) => e !== entry));
    await appendLog("info", `예약 취소: ${entry.agentTitles.join(", ")} → ${entry.targetName}`);
  });

const BUSY = new Set(["running", "initializing"]);

async function isBusy(paseo: PaseoApi, agentId: string): Promise<boolean> {
  const agent = paseo.agents.ref(agentId);
  await agent.refresh();
  return agent.status !== null && BUSY.has(agent.status);
}

/** Whether any agent on this host is working; the daemon keeps each record's status current. */
async function hostBusy(): Promise<boolean> {
  return (await readAgents()).some(({ record }) => !record.archivedAt && BUSY.has(record.lastStatus));
}

/**
 * Moves now when no agent on the host is working, since the move restarts the daemon and would
 * cut their turns; otherwise queues the move until the host is idle.
 */
export async function requestMove(
  paseo: PaseoApi,
  input: { agentIds: string[]; sourceWorkspaceId: string; targetWorkspaceId: string },
): Promise<{ queued: boolean }> {
  const busy = (await hostBusy()) || (await Promise.all(input.agentIds.map((id) => isBusy(paseo, id)))).some(Boolean);
  if (!busy) {
    await moveAgents(input.agentIds.map((agentId) => ({ agentId, targetWorkspaceId: input.targetWorkspaceId })));
    return { queued: false };
  }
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
    targetWorkspaceId: input.targetWorkspaceId,
    sourceName: name(input.sourceWorkspaceId),
    targetName: name(input.targetWorkspaceId),
    createdAt: new Date().toISOString(),
  };
  await locked(async () => {
    await saveQueue([...(await loadQueue()), entry]);
    await appendLog("info", `예약: ${entry.agentTitles.join(", ")} → ${entry.targetName} (작업 중인 에이전트가 모두 끝나면 이동)`);
  });
  return { queued: true };
}

/**
 * Drops what can no longer move, and starts one daemon restart for every entry whose agents are
 * all done. A move stops this plugin, so entries leave the queue before it starts.
 */
export async function tick(notify: Notify): Promise<void> {
  const ready: MoveQueueEntry[] = [];
  await locked(async () => {
    const queue = await loadQueue();
    if (queue.length === 0) return;
    const workspaces = await readWorkspaces();
    const agents = await readAgents();
    const keep: MoveQueueEntry[] = [];
    const busy = agents.some(({ record }) => !record.archivedAt && BUSY.has(record.lastStatus));
    for (const entry of queue) {
      const problem = (message: string) => {
        notify("에이전트 이동 예약 취소", message);
        return appendLog("error", message);
      };
      const target = workspaces.find((w) => w.workspaceId === entry.targetWorkspaceId);
      if (!target || target.archivedAt) {
        await problem(`대상 워크스페이스(${entry.targetName})가 없어져 취소: ${entry.agentTitles.join(", ")}`);
        continue;
      }
      const ids: string[] = [];
      const titles: string[] = [];
      entry.agentIds.forEach((id, i) => {
        const record = agents.find((a) => a.record.id === id)?.record;
        const title = entry.agentTitles[i];
        if (!record || record.archivedAt) return void problem(`에이전트(${title})가 없어져 이동 취소`);
        if (record.workspaceId !== entry.sourceWorkspaceId)
          return void problem(`에이전트(${title})가 이미 ${entry.sourceName}에 없어 이동 취소`);
        ids.push(id);
        titles.push(title);
      });
      if (ids.length === 0) continue;
      // Waits for every agent on the host, not only these: the move restarts the daemon.
      (busy ? keep : ready).push({ ...entry, agentIds: ids, agentTitles: titles });
    }
    await saveQueue(keep);
    for (const entry of ready) await appendLog("info", `예약 실행: ${entry.agentTitles.join(", ")} → ${entry.targetName}`);
  });
  if (ready.length === 0) return;
  try {
    await moveAgents(ready.flatMap((e) => e.agentIds.map((agentId) => ({ agentId, targetWorkspaceId: e.targetWorkspaceId }))));
  } catch (error) {
    const message = `예약 이동 실패: ${error instanceof Error ? error.message : String(error)}`;
    notify("에이전트 이동 실패", message);
    await locked(() => appendLog("error", message));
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
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick(notify)
      .catch((error) => console.error("[move-agents] Queue check failed", error))
      .finally(() => (running = false));
  }, 10_000);
  return () => clearInterval(timer);
}
