/**
 * What the last rendered frame knew that a global key handler cannot see: which surface held focus,
 * whether the model picker was open and whether the composer's caret sat at its start. Written while
 * rendering, read when a key arrives.
 */
export const liveKeyFocus = { focused: "", modelPickerOpen: false, composerCaretAtStart: true };
