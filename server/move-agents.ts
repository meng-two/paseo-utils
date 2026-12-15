import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import type { MoveAgent, MoveWorkspace } from "../shared/move-agents";

export const home = process.env.PASEO_HOME ?? path.join(os.homedir(), ".paseo");
const agentsDir = path.join(home, "agents");
/** Plans, logs, backups and the last result of the helper. */
const workDir = path.join(os.tmpdir(), "paseo-move-agents");
const resultFile = path.join(workDir, "result.json");

/** `~/.paseo/agents/<name>` for a cwd, as Paseo names it. */
const agentDirName = (cwd: string) => cwd.replace(/[:\\/]+/g, "-");

interface WorkspaceRecord {
  workspaceId: string;
  projectId: string;
  cwd: string;
  displayName: string | null;
  title: string | null;
  archivedAt: string | null;
  background?: boolean;
  createdAt?: string;
}

interface ProjectRecord {
  projectId: string;
  projectKey: string;
  displayName: string | null;
  customName: string | null;
}

async function readProjects(): Promise<ProjectRecord[]> {
  return JSON.parse(await readFile(path.join(home, "projects", "projects.json"), "utf8"));
}

interface AgentRecord {
  id: string;
  workspaceId: string;
  cwd: string;
  title: string | null;
  lastStatus: string;
  archivedAt?: string | null;
  internal?: boolean;
}

export async function readWorkspaces(): Promise<WorkspaceRecord[]> {
  return JSON.parse(await readFile(path.join(home, "projects", "workspaces.json"), "utf8"));
}

/** Every agent record with the file it lives in. */
export async function readAgents(): Promise<{ file: string; record: AgentRecord }[]> {
  const out: { file: string; record: AgentRecord }[] = [];
  for (const dir of await readdir(agentsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const full = path.join(agentsDir, dir.name);
    for (const name of await readdir(full)) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(full, name);
      try {
        out.push({ file, record: JSON.parse(await readFile(file, "utf8")) });
      } catch (error) {
        console.error(`[move-agents] Skipping unreadable ${file}`, error);
      }
    }
  }
  return out;
}

export async function moveSources(workspaceId: string): Promise<{ workspaces: MoveWorkspace[]; agents: MoveAgent[] }> {
  const all = await readWorkspaces();
  const projects = await readProjects();
  const workspaces = all
    // The sidebar hides background workspaces; keep the one the dialog was opened from.
    .filter((w) => !w.archivedAt && (!w.background || w.workspaceId === workspaceId))
    .map((w) => {
      const project = projects.find((p) => p.projectId === w.projectId);
      return {
        id: w.workspaceId,
        projectId: w.projectId,
        projectName: project?.customName || project?.displayName || w.projectId,
        projectKey: project?.projectKey ?? w.projectId,
        name: w.title || w.displayName || w.workspaceId,
        cwd: w.cwd,
        createdAt: w.createdAt ?? null,
      };
    });
  const ids = new Set(workspaces.map((w) => w.id));
  const agents = (await readAgents())
    .map(({ record: a }) => a)
    .filter((a) => ids.has(a.workspaceId) && !a.archivedAt && !a.internal)
    .map((a) => ({ id: a.id, workspaceId: a.workspaceId, title: a.title || a.id.slice(0, 8), status: a.lastStatus, cwd: a.cwd }));
  return { workspaces, agents };
}

export async function moveTarget(
  paseo: PaseoApi,
  input:
    | { kind: "existing"; workspaceId: string }
    | { kind: "new"; fromWorkspaceId: string; projectId?: string; title: string },
): Promise<{ workspaceId: string }> {
  if (input.kind === "existing") return { workspaceId: input.workspaceId };
  const from = (await readWorkspaces()).find((w) => w.workspaceId === input.fromWorkspaceId);
  if (!from) throw new Error(`워크스페이스를 찾지 못했습니다: ${input.fromWorkspaceId}`);
  let source: { kind: "directory"; path: string; projectId: string };
  if (input.projectId && input.projectId !== from.projectId) {
    const { projects } = await paseo.projects.list();
    const project = projects.find((p) => p.projectId === input.projectId);
    if (!project) throw new Error(`프로젝트를 찾지 못했습니다: ${input.projectId}`);
    source = { kind: "directory", path: project.projectRootPath, projectId: project.projectId };
  } else {
    source = { kind: "directory", path: from.cwd, projectId: from.projectId };
  }
  const created = await paseo.workspaces.create({
    source,
    title: input.title || undefined,
  });
  return { workspaceId: created.id };
}

/** Runs detached from the daemon: stop, back up, rewrite, start. Argument: the plan file. */
const HELPER = String.raw`
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import * as path from "node:path";

const plan = JSON.parse(readFileSync(process.argv[2], "utf8"));
const log = (line) => appendFileSync(plan.logFile, new Date().toISOString() + " " + line + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const paseo = (...args) => {
  const r = spawnSync("cmd.exe", ["/d", "/s", "/c", '"' + [plan.cli, ...args].map((a) => '"' + a + '"').join(" ") + '"'], { encoding: "utf8", windowsVerbatimArguments: true });
  log("paseo " + args.join(" ") + " -> " + r.status + " " + (r.stdout || "").trim().slice(0, 500) + " " + (r.stderr || "").trim().slice(0, 500));
  return r;
};
const running = () => {
  const r = spawnSync("cmd.exe", ["/d", "/s", "/c", '""' + plan.cli + '" daemon status --json"'], { encoding: "utf8", windowsVerbatimArguments: true });
  try { return JSON.parse(r.stdout).localDaemon === "running"; } catch { return true; }
};
const finish = (result) => {
  writeFileSync(plan.resultFile, JSON.stringify({ ...result, at: new Date().toISOString(), logFile: plan.logFile }));
  log("result " + JSON.stringify(result));
};

const moved = [];
const errors = [];
try {
  await sleep(1500);
  paseo("daemon", "stop", "--keep-terminals", "--timeout", "30");
  let stopped = false;
  for (let i = 0; i < 60 && !(stopped = !running()); i++) await sleep(1000);
  if (!stopped) throw new Error("데몬이 멈추지 않아 이동하지 않았습니다.");
  mkdirSync(plan.backupDir, { recursive: true });
  for (const m of plan.moves) {
    try {
      copyFileSync(m.file, path.join(plan.backupDir, path.basename(m.file)));
      const record = JSON.parse(readFileSync(m.file, "utf8"));
      record.workspaceId = m.workspaceId;
      // A moved agent is meant to show in its new workspace.
      record.archivedAt = null;
      let target = m.file;
      if (m.cwd && m.cwd !== record.cwd) {
        record.cwd = m.cwd;
        const dir = path.join(plan.agentsDir, m.cwd.replace(/[:\\/]+/g, "-"));
        mkdirSync(dir, { recursive: true });
        target = path.join(dir, path.basename(m.file));
      }
      writeFileSync(target, JSON.stringify(record, null, 2));
      if (target !== m.file) unlinkSync(m.file);
      moved.push(m.title);
      log("moved " + m.file + " -> " + target);
    } catch (error) {
      errors.push(m.title + ": " + error.message);
      log("failed " + m.file + " " + error.stack);
    }
  }
  if (running()) errors.push("이동 도중 데몬이 다시 켜져 변경이 덮어써졌을 수 있습니다.");
} catch (error) {
  errors.push(error.message);
  log("aborted " + error.stack);
}
if (!running()) paseo("daemon", "start");
let up = false;
for (let i = 0; i < 120 && !(up = running()); i++) await sleep(1000);
if (!up) errors.push("데몬이 다시 켜지지 않았습니다. 'paseo daemon start'를 실행하세요.");
finish({ moved, errors });
`;

/**
 * The CLI script. `where paseo` from the daemon finds Paseo.exe (the app) first, which is not the
 * CLI, so take the script bundled beside the app, else the `.cmd` on PATH.
 */
function resolveCli(): string {
  const bundled = path.join(path.dirname(process.execPath), "resources", "bin", "paseo.cmd");
  if (existsSync(bundled)) return bundled;
  return execFileSync("where.exe", ["paseo.cmd"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
}

/** The SDK has no rename, so this goes through `paseo agent update`, which the daemon applies live. */
export async function renameAgent(agentId: string, name: string): Promise<{}> {
  const clean = name.replace(/[\r\n]+/g, " ").trim();
  // cmd.exe cannot quote these safely.
  if (/["%^!]/.test(clean)) throw new Error('이름에 " % ^ ! 는 쓸 수 없습니다.');
  if (!/^[\w-]+$/.test(agentId)) throw new Error(`잘못된 에이전트 id: ${agentId}`);
  if (process.platform !== "win32") {
    execFileSync("paseo", ["agent", "update", agentId, "--name", clean], { encoding: "utf8" });
    return {};
  }
  execFileSync("cmd.exe", ["/d", "/s", "/c", `""${resolveCli()}" agent update ${agentId} --name "${clean}""`], {
    encoding: "utf8",
    windowsVerbatimArguments: true,
  });
  return {};
}

/** Restarts the daemon once to move every agent to its own target. */
export async function moveAgents(targets: { agentId: string; targetWorkspaceId: string }[]): Promise<{ logFile: string }> {
  if (process.platform !== "win32") throw new Error(`Unsupported platform: ${process.platform}`);
  const workspaces = await readWorkspaces();
  const agents = await readAgents();
  const moves = targets.map(({ agentId, targetWorkspaceId }) => {
    const target = workspaces.find((w) => w.workspaceId === targetWorkspaceId);
    if (!target) throw new Error(`대상 워크스페이스를 찾지 못했습니다: ${targetWorkspaceId}`);
    const found = agents.find(({ record }) => record.id === agentId);
    if (!found) throw new Error(`에이전트 기록을 찾지 못했습니다: ${agentId}`);
    return {
      file: found.file,
      title: found.record.title || agentId.slice(0, 8),
      workspaceId: targetWorkspaceId,
      cwd: path.resolve(found.record.cwd) === path.resolve(target.cwd) ? null : target.cwd,
    };
  });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(workDir, stamp);
  await mkdir(runDir, { recursive: true });
  const logFile = path.join(runDir, "log.txt");
  const plan = {
    cli: resolveCli(),
    agentsDir,
    moves,
    backupDir: path.join(runDir, "backup"),
    logFile,
    resultFile,
  };
  const planFile = path.join(runDir, "plan.json");
  const helperFile = path.join(runDir, "helper.mjs");
  const launcher = path.join(runDir, "run.cmd");
  await writeFile(planFile, JSON.stringify(plan, null, 2));
  await writeFile(helperFile, HELPER);
  await writeFile(
    launcher,
    // The helper writes log.txt itself; its own output goes elsewhere, as one file cannot take both.
    `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${helperFile}" "${planFile}" > "${path.join(runDir, "helper-out.txt")}" 2>&1\r\n`,
  );
  // Created through WMI so the helper is outside the daemon's process tree and job, and outlives it.
  const command = `cmd.exe /d /c ""${launcher}""`.replace(/'/g, "''");
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${command}' }; if ($r.ReturnValue -ne 0) { exit 1 }`,
    ],
    { stdio: "ignore", windowsHide: true },
  );
  console.log(`[move-agents] Helper started; log: ${logFile}`);
  return { logFile };
}

/** The result the helper left from a move that finished while the daemon was down, once. */
export async function takeMoveResult(): Promise<{ moved: string[]; errors: string[]; logFile: string } | null> {
  try {
    const result = JSON.parse(await readFile(resultFile, "utf8"));
    await rename(resultFile, `${resultFile}.${Date.now()}.seen`);
    return result;
  } catch {
    return null;
  }
}
