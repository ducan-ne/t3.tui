# Parity audit — coverage pass for unit D7a: Right panel: shell and tabs, diffs, files

You are a read-only auditor finishing an audit another pass started. Read `parity/briefs/D7a.audit.md` first: its READ-ONLY rules, background, row shape, field rules and slug rules all apply to you unchanged. Repository: `/Users/anduc/projects/t3.tui`.

The first pass wrote `parity/audit/D7a.audit.jsonl`. For the web files below it has far fewer rows than the files have user-action handlers (rows anchored at the file / action handlers counted by the inventory):

- `t3/apps/web/src/components/diffs/DiffCommentAnnotation.tsx` — 1/7
- `t3/apps/web/src/components/files/AudioPreview.tsx` — 0/2
- `t3/apps/web/src/components/files/BinaryViewer.tsx` — 1/5
- `t3/apps/web/src/components/files/ChunkedMarkdown.tsx` — 0/1
- `t3/apps/web/src/components/files/EpubNarration.tsx` — 0/1
- `t3/apps/web/src/components/files/EpubViewer.tsx` — 0/2
- `t3/apps/web/src/components/files/FileBreadcrumbs.tsx` — 1/7
- `t3/apps/web/src/components/files/FileExplorerPane.tsx` — 0/1
- `t3/apps/web/src/components/files/FilePasswordPrompt.tsx` — 0/1
- `t3/apps/web/src/components/files/NotebookPreview.tsx` — 0/2
- `t3/apps/web/src/components/files/OfficeViewer.tsx` — 0/2
- `t3/apps/web/src/components/files/OpenXmlOfficeViewer.tsx` — 0/1
- `t3/apps/web/src/components/files/PdfViewer.tsx` — 0/10
- `t3/apps/web/src/components/files/ReadOnlySourcePreview.tsx` — 0/1
- `t3/apps/web/src/components/files/RenderedMarkdownFind.tsx` — 1/6
- `t3/apps/web/src/components/files/VirtualTablePreview.tsx` — 0/2
- `t3/apps/web/src/components/files/fileSurfaceChrome.tsx` — 0/3
- `t3/apps/web/src/components/files/office/OfficePages.tsx` — 0/1
- `t3/apps/web/src/components/files/office/Presentation.tsx` — 0/1
- `t3/apps/web/src/components/files/office/Spreadsheet.tsx` — 0/2
- `t3/apps/web/src/components/files/office/WordDocument.tsx` — 0/3

## Your job
For each listed file: open it and enumerate every user action it handles — every `onClick`, `onSelect`, `onSubmit`, `onKeyDown`, `onValueChange`, `onCheckedChange`, `onChange`, `onDrop`, `onDragStart`, context-menu or menu item, hotkey, and confirm/cancel path. Emit one row per distinct user action, with `upstream` = that file:line. Skip an action only when a row in `parity/audit/D7a.audit.jsonl` already covers that same action (same behavior; it may be anchored at a parent file). Use ids that do not collide with existing ids. Verify the TUI side as strictly as the first pass should have: same behavior and same write path for `ported`.

## Final message
Only the new JSONL rows: no prose, no headings, no code fences.
