import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const memoryFile = z.object({
  /** How the viewer names the file, such as `CLAUDE.local.md`. */
  label: z.string(),
  path: z.string(),
  /** The file's text; null when it does not exist. */
  text: z.string().nullable(),
});

export type MemoryFile = z.output<typeof memoryFile>;

/**
 * Claude Code's memory files for a workspace: the user's global `CLAUDE.md`, and the project's
 * `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the workspace directory.
 */
export const claudeMdRpc = defineRpc({
  name: "claude-md.read",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ global: memoryFile, project: z.array(memoryFile) }),
});

/** The project memory files, relative to the workspace directory, in the order they are shown. */
export const PROJECT_MEMORY_FILES = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"] as const;
