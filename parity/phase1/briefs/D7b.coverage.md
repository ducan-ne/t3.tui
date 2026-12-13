# Parity audit — coverage pass for unit D7b: Right panel: pull requests and git actions

You are a read-only auditor finishing an audit another pass started. Read `parity/briefs/D7b.audit.md` first: its READ-ONLY rules, background, row shape, field rules and slug rules all apply to you unchanged. Repository: `/Users/anduc/projects/t3.tui`.

The first pass wrote `parity/audit/D7b.audit.jsonl`. For the web files below it has far fewer rows than the files have user-action handlers (rows anchored at the file / action handlers counted by the inventory):

- `t3/apps/web/src/components/pullRequest/LinkPullRequestDialog.tsx` — 1/4
- `t3/apps/web/src/components/pullRequest/PullRequestActivityUnavailableState.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestCandidatePicker.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/PullRequestChecksPopover.tsx` — 1/4
- `t3/apps/web/src/components/pullRequest/PullRequestCommentBody.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestCompactFilterMenu.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestComposer.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/PullRequestCopyableCode.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestDiffUnavailableState.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/PullRequestGhosts.tsx` — 0/3
- `t3/apps/web/src/components/pullRequest/PullRequestListEmptyState.tsx` — 0/5
- `t3/apps/web/src/components/pullRequest/PullRequestListFilters.tsx` — 3/20
- `t3/apps/web/src/components/pullRequest/PullRequestListGroups.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestMarkdownEditor.tsx` — 0/5
- `t3/apps/web/src/components/pullRequest/PullRequestMarkdownTextarea.tsx` — 0/4
- `t3/apps/web/src/components/pullRequest/PullRequestMoreReplies.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestReviewAnnotation.tsx` — 2/14
- `t3/apps/web/src/components/pullRequest/PullRequestSpeedActions.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestStackLayers.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/PullRequestStackMenu.tsx` — 1/9
- `t3/apps/web/src/components/pullRequest/PullRequestStackPopover.tsx` — 0/7
- `t3/apps/web/src/components/pullRequest/PullRequestSummaryTab.tsx` — 2/16
- `t3/apps/web/src/components/pullRequest/PullRequestThreadLinks.tsx` — 0/3
- `t3/apps/web/src/components/pullRequest/PullRequestTitleEditor.tsx` — 1/6
- `t3/apps/web/src/components/pullRequest/PullRequestsColumn.tsx` — 1/6
- `t3/apps/web/src/components/pullRequest/PullRequestsUnavailableState.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/ThreadPullRequestsPanel.tsx` — 2/9
- `t3/apps/web/src/components/pullRequest/guide/GuideExcerpt.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/guide/GuideRail.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/guide/GuideStop.tsx` — 0/6
- `t3/apps/web/src/components/pullRequest/guide/GuideTour.tsx` — 0/2
- `t3/apps/web/src/components/pullRequest/guide/PullRequestGuideRunCoordinator.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/pullRequestPresentation.tsx` — 0/1
- `t3/apps/web/src/components/pullRequest/useInlineActionConfirm.ts` — 0/1
- `t3/apps/web/src/lib/openPullRequestLink.ts` — 0/1

## Your job
For each listed file: open it and enumerate every user action it handles — every `onClick`, `onSelect`, `onSubmit`, `onKeyDown`, `onValueChange`, `onCheckedChange`, `onChange`, `onDrop`, `onDragStart`, context-menu or menu item, hotkey, and confirm/cancel path. Emit one row per distinct user action, with `upstream` = that file:line. Skip an action only when a row in `parity/audit/D7b.audit.jsonl` already covers that same action (same behavior; it may be anchored at a parent file). Use ids that do not collide with existing ids. Verify the TUI side as strictly as the first pass should have: same behavior and same write path for `ported`.

## Final message
Only the new JSONL rows: no prose, no headings, no code fences.
