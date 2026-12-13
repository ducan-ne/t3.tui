# Parity audit — coverage pass for unit D5b: Thread view: approvals, user input and requests, plans, subagents and side threads, thread details, handoff, banners, MCP sign-in, guest share

You are a read-only auditor finishing an audit another pass started. Read `parity/briefs/D5b.audit.md` first: its READ-ONLY rules, background, row shape, field rules and slug rules all apply to you unchanged. Repository: `/Users/anduc/projects/t3.tui`.

The first pass wrote `parity/audit/D5b.audit.jsonl`. For the web files below it has far fewer rows than the files have user-action handlers (rows anchored at the file / action handlers counted by the inventory):

- `t3/apps/web/src/components/chat/GuestMessageAttachments.tsx` — 0/2
- `t3/apps/web/src/components/chat/LinkRequestCard.tsx` — 2/10
- `t3/apps/web/src/components/chat/McpSignInDialog.tsx` — 0/6
- `t3/apps/web/src/components/chat/ProviderStatusBanner.tsx` — 1/5
- `t3/apps/web/src/components/chat/SecretRequestCard.tsx` — 2/8
- `t3/apps/web/src/components/chat/ThreadActivityBanners.tsx` — 2/7
- `t3/apps/web/src/components/chat/ThreadAutomationsPanel.tsx` — 1/4
- `t3/apps/web/src/components/chat/ThreadDetailsCard.tsx` — 0/1
- `t3/apps/web/src/components/chat/ThreadDetailsPrRow.tsx` — 2/8
- `t3/apps/web/src/components/chat/ThreadHandoffBanner.tsx` — 1/4
- `t3/apps/web/src/components/chat/ThreadLineageWorkflowRow.tsx` — 0/3
- `t3/apps/web/src/components/chat/ThreadSubagentsPanel.tsx` — 2/7
- `t3/apps/web/src/components/chat/ThreadWorkspaceDialog.tsx` — 1/7
- `t3/apps/web/src/components/chat/WorktreeSetupCard.tsx` — 1/4
- `t3/apps/web/src/components/chat/useHandoffProject.tsx` — 0/1
- `t3/apps/web/src/components/chat/useSystemComposerBanners.tsx` — 0/2
- `t3/apps/web/src/components/guest/GuestPage.tsx` — 1/9
- `t3/apps/web/src/components/mcp/UseInAnotherAppDialog.tsx` — 1/18
- `t3/apps/web/src/hooks/useSideThreadTrigger.ts` — 0/3

## Your job
For each listed file: open it and enumerate every user action it handles — every `onClick`, `onSelect`, `onSubmit`, `onKeyDown`, `onValueChange`, `onCheckedChange`, `onChange`, `onDrop`, `onDragStart`, context-menu or menu item, hotkey, and confirm/cancel path. Emit one row per distinct user action, with `upstream` = that file:line. Skip an action only when a row in `parity/audit/D5b.audit.jsonl` already covers that same action (same behavior; it may be anchored at a parent file). Use ids that do not collide with existing ids. Verify the TUI side as strictly as the first pass should have: same behavior and same write path for `ported`.

## Final message
Only the new JSONL rows: no prose, no headings, no code fences.
