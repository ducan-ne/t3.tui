# t3.tui feature verification map

This map is the maintained index of user-facing surfaces for `verify-t3-tui`. Drive the real compiled binary unless a file explicitly says a surface is only diagnostic. Offline mode is deterministic but intentionally sparse. Connected mode is required for real threads, models, workspace data, usage, and live terminal sessions.

| Feature file | Primary surfaces | Offline smoke value | Connected data needed |
| --- | --- | --- | --- |
| [sidebar-inbox-settled.md](sidebar-inbox-settled.md) | Sidebar sections, projects, inbox states, settled threads | Low | Yes |
| [command-palette-and-modals.md](command-palette-and-modals.md) | Command palette, settings modal, connect modal, search, new-thread dialog, snooze | High | Partly |
| [composer-skills-model-picker.md](composer-skills-model-picker.md) | Composer input, autocomplete, skills, pills, provider/model picker | Medium | Yes for real models and skills |
| [thread-markdown-links-scroll.md](thread-markdown-links-scroll.md) | Transcript markdown, tool cards, links, find, scrolling | Low | Yes |
| [right-panel-dock-files-diff.md](right-panel-dock-files-diff.md) | Right panel, dock modes, diff, files, dynamic tabs | Low | Yes |
| [terminal-pty-focus-resize.md](terminal-pty-focus-resize.md) | Terminal drawer, focus transfer, PTY input, tabs, resize, native backend | High | Yes for live shell sessions |
| [settings-theme-usage.md](settings-theme-usage.md) | Settings tabs, display and theme behavior, diagnostics, usage dashboard | Medium | Yes for usage |

Minimum current smoke coverage is the terminal drawer scenario in `terminal-pty-focus-resize.md`: it verifies launch, native backend labeling, focus close behavior, `TIOCSWINSZ` resize action capture, empty stderr, and child teardown without needing server data.
