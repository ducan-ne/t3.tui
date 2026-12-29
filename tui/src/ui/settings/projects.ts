/**
 * Settings › Projects (web `ProjectsSettings` and `ProjectSettingsPanel`): the notice with a choice per
 * project when none is picked, the panel for a project or checkout scope (overview, Checkouts, Danger),
 * and the unavailable states. Web's Defaults, Actions, Repositories and Worktree layout sections go
 * between the overview and Checkouts once they are ported; the page's "Import projects" section and the
 * environment-level Actions are not built yet either.
 */
import type { SidebarProjectGroupingMode } from "../../t3-bridge/index.ts";
import {
  PROJECT_SCRATCH_TITLE,
  canOrganizeProjectGroup,
  hasDefaultProjectIcon,
  projectSettingsTarget,
  scopeProjectSettingsGroup,
  type ProjectSettingsTarget,
} from "../../state/projectSettings.ts";
import {
  projectScopeMenuGroups,
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeEnvironmentLabels,
  settingsScopeProjectMachines,
  type SettingsScopeMember,
} from "../../state/scopedSettings.ts";
import { WORKTREE_LAYOUT_COMMAND_LABELS } from "../../state/worktreeLayoutApproval.ts";
import { WORKTREE_LAYOUT_COMMAND_TITLES, worktreeLayoutKey } from "../../state/projectWorktreeLayout.ts";
import { settingsScopeContextOf, type SettingsScopeContext } from "../../state/settingsScopeContext.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";

const SEARCH_TERMS = ["project settings name icon scripts model workspace grouping checkout remove t3.json"] as const;

type GroupingSelection = SidebarProjectGroupingMode | "inherit";

const GROUPING_SELECTIONS: readonly GroupingSelection[] = ["inherit", "repository", "repository_path", "separate"];
const GROUPING_LABELS: Readonly<Record<SidebarProjectGroupingMode, string>> = {
  repository: "Group by repository",
  repository_path: "Group by repository path",
  separate: "Keep separate",
};

function row(input: Omit<SettingRow, "category" | "kind"> & { readonly kind: SettingRow["kind"] }): SettingRow {
  return { category: "projects", ...input };
}

function section(id: string, label: string): SettingRow {
  return row({ id: `projects:section:${id}`, kind: "section", label, searchTerms: SEARCH_TERMS });
}

/** The pane draws one line per row and cuts it short, so a notice is split into lines that fit. */
const NOTICE_COLUMNS = 60;

function notice(id: string, text: string): SettingRow[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= NOTICE_COLUMNS) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.map((label, index) =>
    row({ id: `projects:info:${id}:${index}`, kind: "info", label, searchable: false }),
  );
}

export function projectsRows(state: TuiAppState, actions: TuiAppActions): SettingRow[] {
  const context = settingsScopeContextOf(state, "scoped");
  const target = projectSettingsTarget(context);
  if (target !== null) return panelRows(state, actions, context, target);
  if (context.scope.kind === "unavailable") return unavailableRows(actions, context);
  return noticeRows(state, actions, context);
}

const canChangeProject = (state: TuiAppState, member: Pick<SettingsScopeMember, "environmentId">) =>
  state.environments?.find((environment) => environment.environmentId === member.environmentId)?.orchestrationOperateAllowed === true;

/** Web's empty state and `ProjectList`: the message, Add project, and one choice per project with its Remove. */
function noticeRows(state: TuiAppState, actions: TuiAppActions, context: SettingsScopeContext): SettingRow[] {
  const { groups, search, availableEnvironments } = context;
  const choices = projectScopeMenuGroups(groups, search);
  const nameCounts = new Map<string, number>();
  for (const group of choices) nameCounts.set(group.displayName, (nameCounts.get(group.displayName) ?? 0) + 1);
  return [
    row({
      id: "projects:section:projects",
      kind: "section",
      label: "Projects",
      searchTerms: SEARCH_TERMS,
    }),
    ...notice("choose", "Choose a project to manage its name, icon, checkouts and actions."),
    ...(actions.openAddProjectModal === undefined
      ? []
      : [row({
          id: "projects:add",
          kind: "action",
          label: "Add project",
          valueText: "Add",
          searchTerms: ["add project open folder clone"],
          run: () => actions.openAddProjectModal?.(),
        })]),
    ...(choices.length === 0 ? [] : [section("your-projects", "Your projects")]),
    ...choices.map((group) => {
      // A picked environment narrows what Remove takes to that machine's checkouts.
      const members = group.memberProjects.filter(
        (member) => search.machine === undefined || member.environmentId === search.machine,
      );
      const removable = members.length > 0 && members.every((member) => canChangeProject(state, member));
      return row({
        id: `projects:choice:${group.projectKey}`,
        kind: "action",
        label: group.displayName,
        valueText: "Open",
        description: [
          ...(group.archived ? ["Archived"] : []),
          ...((nameCounts.get(group.displayName) ?? 0) > 1 ? settingsScopeProjectMachines(group, availableEnvironments) : []),
          group.workspaceRoot,
        ].join(" · "),
        searchTerms: [group.displayName, group.workspaceRoot],
        run: () => actions.selectSettingsScope?.(selectProjectAxis(search, group.projectKey)),
        ...(removable
          ? {
              secondary: {
                key: "d",
                label: "Remove",
                run: () => void actions.projectSettings?.remove(
                  {
                    group: scopeProjectSettingsGroup(group, members),
                    allMembers: group.memberProjects,
                    hasOtherMembers: members.length < group.memberProjects.length,
                  },
                  members,
                ),
              },
            }
          : {}),
      });
    }),
  ];
}

/** The message web shows in place of the page, with the way back to every environment while one is picked. */
function unavailableRows(actions: TuiAppActions, context: SettingsScopeContext): SettingRow[] {
  const { scope, search } = context;
  if (scope.kind !== "unavailable") return [];
  return [
    ...notice("unavailable", scope.message),
    ...(search.machine !== undefined || search.checkout !== undefined
      ? [
          row({
            id: "projects:show-all-environments",
            kind: "action",
            label: "Show all environments",
            valueText: "Show",
            searchable: false,
            run: () => actions.selectSettingsScope?.(selectEnvironmentAxis(search, null)),
          }),
        ]
      : []),
  ];
}

function iconDescription(icon: ProjectSettingsTarget["group"]["projectIcon"], faviconPath: string | null): string {
  if (icon?.kind === "lucide") return `${icon.name} · ${icon.color}`;
  if (icon?.kind === "monogram") return `${icon.text} · ${icon.color}`;
  if (icon?.kind === "emoji") return icon.emoji;
  return faviconPath ?? "Automatic";
}

function groupingLabel(selection: GroupingSelection, globalMode: SidebarProjectGroupingMode): string {
  return selection === "inherit" ? `Default (${GROUPING_LABELS[globalMode]})` : GROUPING_LABELS[selection];
}

function panelRows(
  state: TuiAppState,
  actions: TuiAppActions,
  context: SettingsScopeContext,
  target: ProjectSettingsTarget,
): SettingRow[] {
  const controller = actions.projectSettings;
  const { group, allMembers, hasOtherMembers } = target;
  const members = group.memberProjects;
  const environments = state.environments ?? [];
  const editable = (member: Pick<SettingsScopeMember, "environmentId">) => canChangeProject(state, member);
  const canEdit = members.every(editable);
  const canOrganize = allMembers.every(editable) && canOrganizeProjectGroup(allMembers, environments);
  const organizing = state.projectSettings?.organizing === true;
  const savingIcon = state.projectSettings?.savingIcon === true;
  const globalMode = state.clientSettings?.sidebarProjectGroupingMode ?? "repository";
  const overrides = state.clientSettings?.sidebarProjectGroupingOverrides ?? {};
  const hasMultipleCheckouts = members.length > 1;
  const canResetScratchTitle =
    members.every((member) => member.isScratch) && members.some((member) => member.title !== PROJECT_SCRATCH_TITLE);

  const rows: SettingRow[] = [
    ...notice("keep-scope", "Can't find a setting? Keep this project picked above and hop to any other settings page."),
    section("project", "Project"),
  ];
  if (!canEdit) {
    rows.push(
      ...notice(
        "read-only",
        members.length > 1
          ? "Shared settings require permission to change every checkout in this group."
          : "This connection cannot change this project.",
      ),
    );
  }
  rows.push(
    row({
      id: "projects:name",
      kind: "text",
      label: "Name",
      valueText: group.displayName,
      textValue: group.displayName,
      description: "The shared name for this project group in the sidebar and thread lists.",
      searchTerms: ["project name rename title"],
      readOnly: !canEdit,
      saveText: (value) => controller?.rename(target, value) ?? false,
      ...(canResetScratchTitle ? { reset: () => void controller?.resetName(target) } : {}),
    }),
    row({
      id: "projects:icon",
      kind: "action",
      label: "Project icon",
      valueText: iconDescription(group.projectIcon, group.faviconPath),
      searchTerms: ["project icon favicon emoji monogram"],
      readOnly: savingIcon || !canEdit,
      ...(members.some((member) => !hasDefaultProjectIcon(member))
        ? { reset: () => void controller?.resetIcon(target) }
        : {}),
    }),
  );
  if (canOrganize) {
    rows.push(
      row({
        id: "projects:pin",
        kind: "boolean",
        label: "Pin",
        valueText: group.pinned ? "On" : "Off",
        description: "Pinned projects come first in project pickers.",
        searchTerms: ["pin project favorite"],
        readOnly: organizing,
        run: () => void controller?.setPinned(target, !group.pinned),
      }),
      row({
        id: "projects:archive",
        kind: "action",
        label: "Archive",
        valueText: group.archived ? "Unarchive" : "Archive",
        description: group.archived
          ? "Hidden from project pickers. Threads and files are kept."
          : "Hides the project from project pickers. Threads and files are kept.",
        searchTerms: ["archive unarchive project"],
        readOnly: organizing,
        run: () => void controller?.setArchived(target, !group.archived),
      }),
    );
  }

  rows.push(...worktreeLayoutRows(state, actions, members));
  const environmentIds = new Set(members.map((member) => member.environmentId));
  const labelsOf = (member: SettingsScopeMember) => {
    const environment = context.availableEnvironments.find((candidate) => candidate.environmentId === member.environmentId);
    return environment
      ? settingsScopeEnvironmentLabels(environment, context.availableEnvironments)
      : { primary: member.environmentLabel ?? "Environment", secondary: member.environmentId };
  };
  rows.push(
    section("checkouts", "Checkouts"),
    ...notice(
      "checkouts",
      "Grouping rule decides how each checkout joins project groups in the sidebar. Changing it can move a checkout to a different project.",
    ),
  );
  for (const member of members) {
    const selection: GroupingSelection = overrides[member.physicalProjectKey] ?? "inherit";
    const { primary, secondary } = labelsOf(member);
    rows.push(
      row({
        id: `projects:checkout:${member.physicalProjectKey}`,
        kind: "choice",
        label: environmentIds.size === 1 ? (member.environmentLabel ?? "Environment") : primary,
        valueText: groupingLabel(selection, globalMode),
        choiceLabels: GROUPING_SELECTIONS.map((candidate) =>
          candidate === "inherit" ? "Use global default" : GROUPING_LABELS[candidate],
        ),
        description: [environmentIds.size === 1 ? "" : secondary, member.workspaceRoot].filter(Boolean).join(" · "),
        searchTerms: ["checkout grouping rule repository separate", member.workspaceRoot],
        run(direction = 1) {
          const index = GROUPING_SELECTIONS.indexOf(selection);
          const next = GROUPING_SELECTIONS[(index + direction + GROUPING_SELECTIONS.length) % GROUPING_SELECTIONS.length]!;
          controller?.setCheckoutGrouping(member, next);
        },
        ...(hasMultipleCheckouts && editable(member)
          ? { secondary: { key: "d", label: "Remove", run: () => void controller?.remove(target, [member]) } }
          : {}),
      }),
    );
  }

  const removeLabel = hasOtherMembers ? "Remove checkout" : hasMultipleCheckouts ? "Remove this project everywhere" : "Remove project";
  rows.push(
    section("danger", "Danger"),
    row({
      id: "projects:danger",
      kind: "action",
      label: removeLabel,
      valueText: hasOtherMembers ? "Remove checkout" : hasMultipleCheckouts ? "Remove all entries" : "Remove project",
      description: hasOtherMembers
        ? "Deletes the selected machine's checkout entries and their threads. Other machines and files on disk are not touched."
        : hasMultipleCheckouts
          ? `Deletes all ${members.length} checkout entries and their threads on every machine. Files on disk are not touched.`
          : "Deletes the project entry and its threads. Files on disk are not touched.",
      searchTerms: ["remove delete project checkout danger"],
      readOnly: !canEdit,
      run: () => void controller?.remove(target, members),
    }),
  );
  return rows;
}

/**
 * Web's `ProjectWorktreeLayoutSettings`: each checkout's `worktreeLayout` commands from its `t3.json`, with
 * Approve or Revoke. Most projects declare none and then there is nothing to show; a failed first read shows
 * the failure with Retry rather than passing for a project without commands.
 */
function worktreeLayoutRows(state: TuiAppState, actions: TuiAppActions, members: readonly SettingsScopeMember[]): SettingRow[] {
  const controller = actions.projectWorktreeLayout;
  if (controller === undefined) return [];
  const checkouts = members.filter((member) => !member.isScratch);
  const rows: SettingRow[] = [];
  for (const member of checkouts) {
    const access = controller.access(member);
    if (!access.canRead) continue;
    controller.ensureLoaded(member);
    const entry = state.projectWorktreeLayout?.[worktreeLayoutKey(member)];
    if (entry === undefined) continue;
    const id = `layout:${member.physicalProjectKey}`;
    const connected = state.environments?.find((environment) => environment.environmentId === member.environmentId)?.phase === "connected";
    const where = checkouts.length > 1 ? [`${member.environmentLabel ?? "Environment"} · ${member.workspaceRoot}`] : [];
    if (entry.commands === null) {
      if (entry.error !== null) {
        rows.push(
          section(`${id}:section`, "Worktree layout"),
          row({
            id: `projects:${id}:retry`,
            kind: "action",
            label: "Could not load the worktree layout commands",
            valueText: "Retry",
            description: entry.error,
            searchTerms: ["worktree layout retry"],
            run: () => void controller.reload(member),
          }),
        );
      }
      continue;
    }
    if (entry.commands.length === 0) continue;
    rows.push(
      section(`${id}:section`, "Worktree layout"),
      ...notice(
        `${id}:about`,
        access.policyDenial ??
          "This project's t3.json sets up worktree threads with its own commands. They run on this environment's machine with your permissions, and only as approved here: a command whose text changes needs approval again.",
      ),
      ...where.flatMap((line, index) => notice(`${id}:where:${index}`, line)),
    );
    for (const command of entry.commands) {
      const status = access.policyDenial !== undefined ? "Off" : command.approved ? "Approved" : "Needs approval";
      rows.push(
        row({
          id: `projects:${id}:${command.kind}`,
          kind: "action",
          label: `${WORKTREE_LAYOUT_COMMAND_TITLES[command.kind]} · ${status}`,
          valueText: command.approved ? "Revoke" : "Approve",
          description: WORKTREE_LAYOUT_COMMAND_LABELS[command.kind],
          searchTerms: ["worktree layout command approve revoke t3.json", command.command],
          readOnly:
            !access.canApprove || !connected || entry.saving !== null || entry.loading || (!command.approved && access.policyDenial !== undefined),
          run: () => void controller.setApproved(member, command, !command.approved),
        }),
        ...command.command.split("\n").flatMap((line, index) => notice(`${id}:${command.kind}:text:${index}`, `  ${line}`)),
      );
    }
    if (!access.canApprove) {
      rows.push(...notice(`${id}:cannot`, "This connection cannot approve commands. Use a client that can use the terminal."));
    }
    if (entry.error !== null) rows.push(...notice(`${id}:error`, entry.error));
  }
  return rows;
}
