import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";
import type { PaseoApi } from "@getpaseo/client";
import { type MemoryFile, PROJECT_MEMORY_FILES } from "../shared/claude-md";
import { workspaceRoot } from "./paths";

async function readMemory(label: string, file: string): Promise<MemoryFile> {
  try {
    return { label, path: file, text: await readFile(file, "utf8") };
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return { label, path: file, text: null };
    throw error;
  }
}

/** The global memory file and the workspace's project memory files, missing ones with null text. */
export async function readClaudeMd(paseo: PaseoApi, workspaceId: string) {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), ".claude");
  const root = await workspaceRoot(paseo, workspaceId);
  const [global, ...project] = await Promise.all([
    readMemory("CLAUDE.md", path.join(configDir, "CLAUDE.md")),
    ...PROJECT_MEMORY_FILES.map((name) => readMemory(name, path.join(root, ...name.split("/")))),
  ]);
  return { global: global!, project };
}

/** Folders the file-name search never enters: dependencies, VCS data, and Claude Code's own data. */
const SKIPPED = new Set([
  "node_modules",
  ".git",
  "projects",
  "plugins",
  "file-history",
  "todos",
  "shell-snapshots",
  "debug",
  "statsig",
  "cache",
  "logs",
]);
const SEARCH_DEPTH = 4;

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** The first file named `name` (case-insensitive) under `root`, nearest folders first. */
async function findByName(root: string, name: string): Promise<string | null> {
  let level = [root];
  for (let depth = 0; depth < SEARCH_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const folder of level) {
      let entries;
      try {
        entries = await readdir(folder, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isFile() && entry.name.toLowerCase() === name) return path.join(folder, entry.name);
        if (entry.isDirectory() && !SKIPPED.has(entry.name)) next.push(path.join(folder, entry.name));
      }
    }
    level = next;
  }
  return null;
}

/** The file `written` in a memory file in `base` names; null when none is found. */
export async function findClaudeMdTarget(paseo: PaseoApi, workspaceId: string, base: string, written: string) {
  // Line numbers and anchors are not part of the file name.
  const target = written.replace(/#.*$/, "").replace(/:\d+(-\d+)?$/, "").trim();
  const expanded = /^~[\/]/.test(target) ? path.join(homedir(), target.slice(2)) : target;
  const root = await workspaceRoot(paseo, workspaceId);
  const candidates = path.isAbsolute(expanded) ? [expanded] : [path.join(base, expanded), path.join(root, expanded)];
  for (const candidate of candidates) if (await isFile(candidate)) return { path: path.resolve(candidate) };
  const name = expanded.split(/[\/]/).pop()?.toLowerCase();
  return { path: name ? await findByName(base, name) : null };
}
