# Thread markdown, links, find, and scrolling

## Sub-features

- User and assistant transcript rendering.
- Markdown headings, lists, tables, task lists, footnotes, and fenced code highlighting.
- Tool-call cards, run folds, proposed plans, queued runs, prompts, and subagent rows.
- OSC 8 hyperlinks and copyable or openable URLs.
- Thread find with Ctrl+F, match counts, Enter, `n`, and `N`.
- Transcript scrolling with PageUp, PageDown, keyboard scrolling, and mouse wheel events.
- Per-thread scroll position retention.

## How to get to it (user POV)

Open a thread from the sidebar in connected mode. Read the transcript in the center surface. Press Ctrl+F to search within the thread. Use PageUp and PageDown or the mouse wheel over the transcript. Link rows or URL actions can copy or open links depending on the terminal and app frame support.

## Driving it with verify-tui-pty.py

This surface needs connected data. First capture the sidebar and select a thread that is visible in the user's live data. Then use a scenario shaped like this:

```json
[
  {"type":"wait_text","contains":"Projects & Threads","timeout_ms":7000},
  {"type":"snapshot","name":"thread-list"},
  {"type":"key","name":"down"},
  {"type":"key","name":"enter"},
  {"type":"wait","ms":700},
  {"type":"snapshot","name":"thread-open"},
  {"type":"key","name":"pageup"},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"thread-pageup"},
  {"type":"wheel","col":70,"row":12,"direction":"down","ticks":3},
  {"type":"wait","ms":250},
  {"type":"snapshot","name":"thread-wheel-down"},
  {"type":"key","name":"ctrl+f"},
  {"type":"wait_text","contains":"/","timeout_ms":1500},
  {"type":"snapshot","name":"thread-find-open"},
  {"type":"key","name":"escape"}
]
```

For link evidence, inspect `.raw.ansi` for OSC 8 sequences of the form `ESC ] 8 ; ;`. Compare the raw artifact with the plain screen because plain text intentionally strips styling and link control bytes.

## Gotchas

- Offline mode only shows the welcome message, not a real transcript. It cannot prove markdown, link, or thread-scroll parity.
- Do not assume the first Down and Enter path opens a thread in every account. Capture `thread-list` first and adjust the path to visible data.
- Page scrolling can be a no-op for a short transcript. Use a long thread for meaningful assertions.
- `ctrl+f` is a global fallback binding but can be remapped by server keybindings.
- Implement Plan and other feed actions can mutate or start work. Do not activate them for passive verification.
