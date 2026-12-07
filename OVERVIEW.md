Small conveniences for Paseo.

Press Ctrl+Shift+C while a workspace is open to launch Windows Terminal. On a file tab it starts in that file's directory; on any other tab it starts in the workspace's directory (the worktree directory for worktree workspaces, otherwise the project root). The terminal opens on the daemon machine. The shortcut works in the desktop and browser apps, not on mobile, and is ignored while focus is inside a Paseo terminal so its copy shortcut keeps working.

Requires a Windows daemon with Windows Terminal (`wt.exe`) installed.

## File paths

These shortcuts work on the active tab of the open workspace. Keys match physical positions, so they work in any input language.

- **Shift+Alt+R**: on a file tab, opens the system file manager with that file selected. On any other tab, such as an agent, opens the workspace directory. The file manager opens on the daemon machine: Explorer on Windows, Finder on macOS, and the containing folder through `xdg-open` on Linux.
- **Alt+L**: copies the file tab's path relative to the workspace directory, such as `docs/plan.md`. With text selected in the file, the selected lines follow, such as `docs/plan.md:12` or `docs/plan.md:12-18`.
- **Ctrl+Alt+L**: like Alt+L, with the absolute path.

In a source editor, the selected lines come from the editor. In a rendered view such as a Markdown preview, the selected text is searched in the file, ignoring markup and link targets; repeated text is told apart by how often it appears before the selection. When the text is not found, only the path is copied. While the paseo-doc-ask input box is open, its selected passage counts as the selection.

Paseo has no API for the active tab, so the plugin reads the tab bar. With split panes, it uses the pane last clicked or selected in. A Paseo update that changes the tab bar can break these shortcuts.

## Fast scrolling

Hold Alt while turning the mouse wheel to scroll the area under the pointer five times as far as usual. It works on any scrollable area, including the workspace list, chat timelines, files, and terminals, in the desktop and browser apps. Add Shift to scroll sideways.

## Jump between your messages

Press Alt+PageUp or Alt+PageDown to scroll the agent timeline to your previous or next message. With split panes, it uses the pane you last clicked. Desktop and browser apps only.

## View CLAUDE.md

The Command Center item **CLAUDE.md 보기 (전역 / 프로젝트)** opens a dialog over the window with Claude Code's memory files in two separate cards side by side (a workspace tab when the sidebar, which holds the dialog, is not mounted): the global `CLAUDE.md` (in `CLAUDE_CONFIG_DIR`, or `~/.claude`) on the left, and the workspace's `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` on the right, one tab each. The daemon reads the files; the tab renders them as Markdown, read-only, with `@` import lines as written. Narrow windows stack the two columns. Tabs of missing project files are disabled. In the dialog, clicking a link or a file-like code span finds the file the way the 문서 질문 plugin does (as written, from the memory file's folder, from the workspace directory, then by name under that folder, skipping Claude Code's data folders) and opens it in a file tab.
