# paseo-utils

[한국어](README.ko.md)

Small keyboard conveniences for [Paseo](https://paseo.sh): open a terminal, reveal a file, copy a path, open a file by path, scroll fast, and move tabs between workspaces.

## Install

```bash
paseo plugin add git:meng-two/paseo-utils
```

Plugins must be enabled on the daemon (**Settings → Plugins → Enable plugins**). Requires Paseo `>=0.20.0`.

## Keys

| Key | Action |
|---|---|
| Ctrl+Shift+C | Open Windows Terminal in the file's folder or the workspace folder |
| Shift+Alt+R | Reveal the file in the file manager (Explorer, Finder, or `xdg-open`) |
| Alt+L | Copy the relative path, plus the selected lines (`docs/plan.md:12-18`) |
| Ctrl+Alt+L | Same as Alt+L, with the absolute path |
| Alt+Wheel | Scroll 5x faster (add Shift to scroll sideways) |
| Alt+PgUp / Alt+PgDn | Jump to the previous / next user message in the agent timeline |
| Ctrl+Shift+O | Open a file by path in a tab (absolute, or relative to the workspace) |

## View CLAUDE.md

Command Center (Ctrl+K) → **CLAUDE.md 보기 (전역 / 프로젝트)**. A dialog over the window shows two separate cards: the global `~/.claude/CLAUDE.md` on the left and the project's `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` (one tab each) on the right. Tabs of missing files are disabled. Clicking a link or file name inside (such as `coding.md`) finds that file (as written, from the md file's folder, the workspace, then by name) and opens it in a tab, closing the dialog. Click outside, ✕ or Esc closes it. With the sidebar hidden it opens as a workspace tab instead. Read-only; `@` import lines are shown as written. The refresh icon reads them again.

## Manage workspaces

Command Center (Ctrl+K) → **워크스페이스 관리** (search `wsmanage`).

| Feature | Detail |
|---|---|
| Move tabs | Move agent and file tabs to another workspace, or a new one in a chosen project |
| List | Tabs in tab order with icons; the current tab is selected by default |
| Workspaces | All projects, in sidebar order, in a searchable dropdown with project headers |
| Rename agent | **변경** button on the agent row; clicking the rest of the row toggles selection |
| Agent moves | Restart the daemon; if any agent on the host is working, the move is queued and runs when all are idle |
| History | Queued moves and errors are shown when present |

- Moving agents edits their records (backed up first) and restarts the daemon. Windows daemon only.
- File tabs move right away (with a new workspace, when the move runs).

## Notes

- Ctrl+Shift+C needs a Windows daemon with Windows Terminal (`wt.exe`).
- The terminal and file manager open on the **daemon machine**.
- Desktop and web only.
- Ctrl+Shift+O and the workspace manager need the sidebar shown.
- It reads Paseo's tab bar to find the active tab, so a Paseo update can break it. With split panes, it uses the pane you last clicked.
