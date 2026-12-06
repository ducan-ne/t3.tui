# t3.tui feature verification map

This map is the maintained index of user-facing surfaces for `verify-t3-tui`. Drive the real compiled binary unless a file explicitly says a surface is only diagnostic. Offline mode is deterministic and proves chrome, modals, pickers, splitters, drawer focus/resize, and right-panel tab mechanics. Connected mode is required for real threads, models, workspace files/diffs, thread details data, usage, and live terminal sessions.

| Feature file | Primary surfaces | Offline smoke value | Connected data needed |
| --- | --- | --- | --- |
| [sidebar-inbox-settled.md](sidebar-inbox-settled.md) | Sidebar modes (`Inbox`/`Projects`), search, project scope popover, `[+ Add project]`, footer nav, sort/sections, older-settled paging, `PaneSplitter` | Medium | Yes for live threads and paging |
| [command-palette-and-modals.md](command-palette-and-modals.md) | Command palette (`Ctrl+K`), `Add project` modal, `New thread` dialog, thread search, connect, snooze, overlay backdrop immunity | High | Partly |
| [composer-skills-model-picker.md](composer-skills-model-picker.md) | Composer (`Ask anything...`), unified `Provider / Model` picker (Effort, Permissions, Plan mode), `/stash`/`/pop`, skills/slash autocomplete, Kitty provider icon | High | Yes for live models and skills |
| [thread-markdown-links-scroll.md](thread-markdown-links-scroll.md) | Borderless thread canvas, scrollable row-0 history banner, markdown/subagent cards, Kitty image overlays, drag-select, OSC 8 links, `Ctrl+F` Find bar | Medium | Yes for live transcript and links |
| [thread-details-and-drafts.md](thread-details-and-drafts.md) | `Ctrl+I` inline vs narrow popover Thread Details, right-click/`m` customize menu, `[`/`]` block reorder, Draft Thread hero, Add Project routing | Low | Yes for live thread details and drafts |
| [right-panel-dock-files-diff.md](right-panel-dock-files-diff.md) | Right panel (`Ctrl+D`), dock modes (`[dock]`/`[sheet]`/`[max]`), tab bar/context menu/`[+]` Add Surface menu, Files tree, File viewer, Diff toolbar, PR/Issue/Turns/Side Chat tabs | Medium | Yes for files, diffs, PRs, issues, workflows |
| [terminal-pty-focus-resize.md](terminal-pty-focus-resize.md) | Terminal drawer (`Ctrl+J`), focus coordinator restore, `Alt+1`..`Alt+9` tabs, PTY input, `anyEventMouse` (`?1003h`), `PaneSplitter` hover, `TIOCSWINSZ` resize, `ghostty-vt` | High | Yes for live shell sessions |
| [settings-theme-usage.md](settings-theme-usage.md) | Two-pane Settings (`Ctrl+,`, 13 categories, `/` search), P0 settings safety guard, theme polarity & solid surfaces, Diagnostics, Usage dashboard (`/usage`) | High | Yes for live providers and usage |

Minimum current smoke coverage is the offline scenario in `terminal-pty-focus-resize.md` (and `SKILL.md`): it verifies launch (`Ask anything...`), hover-only `PaneSplitter`, native `ghostty-vt` labeling, focus close behavior, `TIOCSWINSZ`/`SIGWINCH` resize action capture, ANSI telemetry (`mouse_1003h`, `kitty_apc_count`), empty stderr, and clean child teardown without needing server data.
