# Parity audit — coverage pass for unit D7c: Right panel: issues, workflows, usage, preview and browser surfaces

You are a read-only auditor finishing an audit another pass started. Read `parity/briefs/D7c.audit.md` first: its READ-ONLY rules, background, row shape, field rules and slug rules all apply to you unchanged. Repository: `/Users/anduc/projects/t3.tui`.

The first pass wrote `parity/audit/D7c.audit.jsonl`. For the web files below it has far fewer rows than the files have user-action handlers (rows anchored at the file / action handlers counted by the inventory):

- `t3/apps/web/src/browser/BrowserDeviceToolbar.tsx` — 1/7
- `t3/apps/web/src/browser/BrowserViewportResizeHandles.tsx` — 1/7
- `t3/apps/web/src/browser/ServerBrowserSurface.tsx` — 1/17
- `t3/apps/web/src/components/preview/PreviewFindBar.tsx` — 1/5
- `t3/apps/web/src/components/preview/PreviewMoreMenu.tsx` — 1/13
- `t3/apps/web/src/components/preview/PreviewUnreachable.tsx` — 1/4
- `t3/apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx` — 1/4
- `t3/apps/web/src/components/workflows/WorkflowReferences.tsx` — 0/1

## Your job
For each listed file: open it and enumerate every user action it handles — every `onClick`, `onSelect`, `onSubmit`, `onKeyDown`, `onValueChange`, `onCheckedChange`, `onChange`, `onDrop`, `onDragStart`, context-menu or menu item, hotkey, and confirm/cancel path. Emit one row per distinct user action, with `upstream` = that file:line. Skip an action only when a row in `parity/audit/D7c.audit.jsonl` already covers that same action (same behavior; it may be anchored at a parent file). Use ids that do not collide with existing ids. Verify the TUI side as strictly as the first pass should have: same behavior and same write path for `ported`.

## Final message
Only the new JSONL rows: no prose, no headings, no code fences.
