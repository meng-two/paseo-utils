import { readFile } from "node:fs/promises";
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
