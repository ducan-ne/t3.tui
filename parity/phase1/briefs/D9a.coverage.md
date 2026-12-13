# Parity audit — coverage pass for unit D9a: Connection, onboarding, pairing, environments, access, T3 Connect account

You are a read-only auditor finishing an audit another pass started. Read `parity/briefs/D9a.audit.md` first: its READ-ONLY rules, background, row shape, field rules and slug rules all apply to you unchanged. Repository: `/Users/anduc/projects/t3.tui`.

The first pass wrote `parity/audit/D9a.audit.jsonl`. For the web files below it has far fewer rows than the files have user-action handlers (rows anchored at the file / action handlers counted by the inventory):

- `t3/apps/web/src/components/ConnectDeviceApprovalCoordinator.tsx` — 1/4
- `t3/apps/web/src/components/auth/ApproveAgentSurface.tsx` — 0/3
- `t3/apps/web/src/components/auth/ConnectAgentSurface.tsx` — 0/4
- `t3/apps/web/src/components/auth/PairingRouteSurface.tsx` — 2/7
- `t3/apps/web/src/components/clerk/ClerkUserProfilePage.tsx` — 0/1
- `t3/apps/web/src/components/clerk/RemoveT3ConnectEnvironmentDialog.tsx` — 0/2
- `t3/apps/web/src/components/clerk/T3ConnectUserProfilePage.tsx` — 1/5
- `t3/apps/web/src/components/clerk/useT3ChatLink.ts` — 0/1
- `t3/apps/web/src/components/cloud/CloudEnvironmentConnectList.tsx` — 1/4
- `t3/apps/web/src/components/cloud/ConnectCliAuthSurface.tsx` — 0/2
- `t3/apps/web/src/components/cloud/ConnectOnboardingDialog.tsx` — 1/8
- `t3/apps/web/src/components/onboarding/WelcomeAgentSetup.tsx` — 0/23
- `t3/apps/web/src/components/onboarding/WelcomePage.tsx` — 5/25
- `t3/apps/web/src/components/settings/AddEnvironmentDialog.tsx` — 3/12
- `t3/apps/web/src/components/settings/AuthorizedClientsSettings.tsx` — 7/23
- `t3/apps/web/src/components/settings/EnvironmentsMap.tsx` — 1/21
- `t3/apps/web/src/components/settings/EnvironmentsMapDetails.tsx` — 1/23
- `t3/apps/web/src/components/settings/LinkAccessPicker.tsx` — 0/1
- `t3/apps/web/src/components/settings/LinkMachineSelect.tsx` — 0/1
- `t3/apps/web/src/components/settings/LinkSeveralEnvironments.tsx` — 1/7

## Your job
For each listed file: open it and enumerate every user action it handles — every `onClick`, `onSelect`, `onSubmit`, `onKeyDown`, `onValueChange`, `onCheckedChange`, `onChange`, `onDrop`, `onDragStart`, context-menu or menu item, hotkey, and confirm/cancel path. Emit one row per distinct user action, with `upstream` = that file:line. Skip an action only when a row in `parity/audit/D9a.audit.jsonl` already covers that same action (same behavior; it may be anchored at a parent file). Use ids that do not collide with existing ids. Verify the TUI side as strictly as the first pass should have: same behavior and same write path for `ported`.

## Final message
Only the new JSONL rows: no prose, no headings, no code fences.
