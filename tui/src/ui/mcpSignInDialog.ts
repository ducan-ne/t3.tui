/**
 * Web's `McpSignInDialog.tsx` as a modal: the paste-back sign-in for an MCP server. The user approves in a browser
 * (Open sign-in page, or Copy link when there is none, over SSH), then pastes the address the browser landed on,
 * often a localhost page on another machine, and finishes. Its state is `state.mcpSignIn`; the rules and the calls
 * are in state/mcpSignIn.ts. Enter in the field finishes, Esc cancels (and drops a result that lands late).
 */
import type { Frame } from "tui";

import { MCP_CALLBACK_URL_MAX_LENGTH } from "../state/mcpSignIn.ts";
import { createFormView, renderFormDialog, type FormCell, type FormItem, type FormView } from "./formDialog.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

/** One form per frame and per opening: a new `state.modal` starts it over. */
const forms = new WeakMap<Frame, { readonly modal: unknown; readonly form: FormView }>();

export function renderMcpSignInDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  const signIn = state.mcpSignIn;
  const mcp = actions.mcpSignIn;
  // The modal outlived its sign-in (a Cancel is landing): nothing to draw.
  if (signIn == null || mcp === undefined) return;
  let opened = forms.get(frame);
  if (opened === undefined || opened.modal !== state.modal) {
    opened = { modal: state.modal, form: createFormView() };
    forms.set(frame, opened);
  }
  const form = opened.form;
  const finishing = signIn.phase === "finishing";
  const empty = signIn.callbackUrl.trim().length === 0;
  const items: FormItem[] = [
    {
      kind: "text",
      text: "Approve access in your browser. It then opens a page that may not load: copy that page's address and paste it here.",
      tone: "muted",
    },
    { kind: "gap" },
  ];
  if (signIn.phase === "starting") items.push({ kind: "text", text: "Starting the sign-in…", tone: "muted" });
  if (signIn.url !== null) {
    items.push({
      kind: "row",
      indent: 0,
      cells: [
        { kind: "button", id: "open-page", label: "Open sign-in page", run: () => mcp.openPage() },
        { kind: "button", id: "copy-link", label: "Copy link", tone: "muted", run: () => mcp.copyLink() },
      ],
    });
    items.push({ kind: "gap" });
    items.push({ kind: "text", text: "Address of the page your browser opened", tone: "text" });
    items.push({
      kind: "row",
      indent: 0,
      cells: [
        {
          kind: "field",
          id: "callback-url",
          label: "Address of the page your browser opened",
          value: signIn.callbackUrl,
          placeholder: "http://localhost:…/callback?code=…",
          onChange: (value) => mcp.setCallbackUrl(value.slice(0, MCP_CALLBACK_URL_MAX_LENGTH)),
        },
      ],
    });
  }
  const retry = signIn.url === null && signIn.phase === "failed";
  const footer: FormCell[] = [
    { kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: () => mcp.cancel() },
    retry
      ? { kind: "button", id: "retry", label: "Try again", run: () => void mcp.retry() }
      : { kind: "button", id: "finish", label: "Finish sign-in", disabled: signIn.url === null || finishing || empty, run: () => void mcp.finish() },
  ];
  renderFormDialog({
    frame,
    styles,
    view: form,
    idPrefix: "t3-mcp-sign-in",
    title: `Sign in to ${signIn.server}`,
    width: 72,
    height: 18,
    items,
    footer,
    error: signIn.phase === "failed" ? signIn.message : null,
    onCancel: () => mcp.cancel(),
    onSubmit: () => void mcp.finish(),
    defaultFocus: signIn.url === null ? "cancel" : "callback-url",
    hint: (focused) => (focused === "field" ? "Paste the address · Enter finish · Tab next · Esc cancel" : "Enter press · Tab next · Esc cancel"),
  });
}
