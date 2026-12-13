# Parity audit — coverage pass for unit D2b: Settings: integrations, browser, source control, secrets, tools (MCP servers, skills), projects

You are a read-only auditor finishing an audit another pass started. Read `parity/briefs/D2b.audit.md` first: its READ-ONLY rules, background, row shape, field rules and slug rules all apply to you unchanged. Repository: `/Users/anduc/projects/t3.tui`.

The first pass wrote `parity/audit/D2b.audit.jsonl`. For the web files below it has far fewer rows than the files have user-action handlers (rows anchored at the file / action handlers counted by the inventory):

- `t3/apps/web/src/components/settings/McpServerDialog.tsx` — 5/18
- `t3/apps/web/src/components/settings/ProjectFaviconPickerDialog.tsx` — 0/2
- `t3/apps/web/src/components/settings/ProjectIconPickerDialog.tsx` — 0/11
- `t3/apps/web/src/components/settings/SecretProviderDialog.tsx` — 1/4

## Your job
For each listed file: open it and enumerate every user action it handles — every `onClick`, `onSelect`, `onSubmit`, `onKeyDown`, `onValueChange`, `onCheckedChange`, `onChange`, `onDrop`, `onDragStart`, context-menu or menu item, hotkey, and confirm/cancel path. Emit one row per distinct user action, with `upstream` = that file:line. Skip an action only when a row in `parity/audit/D2b.audit.jsonl` already covers that same action (same behavior; it may be anchored at a parent file). Use ids that do not collide with existing ids. Verify the TUI side as strictly as the first pass should have: same behavior and same write path for `ported`.

## Final message
Only the new JSONL rows: no prose, no headings, no code fences.
