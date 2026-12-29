/**
 * The settings pages and their sidebar groups, in web's order (`settingsSearch.ts`).
 * A leaf module: the two-pane view reads it at load time, and it sits on an import cycle with the catalog.
 */
export const SETTINGS_CATEGORY_GROUPS = [
  {
    heading: "Preferences",
    headingHidden: true,
    categories: [
      { value: "general", label: "General" },
      { value: "appearance", label: "Appearance" },
      { value: "chat", label: "Chat" },
      { value: "diffs", label: "Diffs & pull requests" },
      { value: "keybindings", label: "Keybindings" },
    ],
  },
  {
    heading: "Agents",
    categories: [
      { value: "providers", label: "Providers" },
      { value: "threads", label: "Threads" },
    ],
  },
  {
    heading: "Code",
    categories: [
      { value: "projects", label: "Projects" },
      { value: "source-control", label: "Source control & issues" },
      { value: "worktrees", label: "Worktrees" },
    ],
  },
  {
    heading: "Connections",
    categories: [{ value: "environments", label: "Environments" }],
  },
  {
    heading: "More",
    headingHidden: true,
    categories: [
      { value: "maintenance", label: "Maintenance" },
      { value: "labs", label: "Labs" },
      { value: "about", label: "About" },
      { value: "archived", label: "Archive" },
      { value: "tui", label: "TUI" },
    ],
  },
] as const;

export type SettingsCategoryValue = (typeof SETTINGS_CATEGORY_GROUPS)[number]["categories"][number]["value"];

export const SETTINGS_CATEGORIES = SETTINGS_CATEGORY_GROUPS.flatMap((group) =>
  group.categories.map((category) => ({
    ...category,
    group: group.heading,
    groupHidden: "headingHidden" in group && group.headingHidden,
  })),
);
