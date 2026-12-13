/**
 * C ABI functions the app resolves with FFI. The native binary links them in and exports them
 * (scripts/build-porf.ts); under Bun they come from the shared libraries.
 */
export const NATIVE_FFI_SYMBOLS = [
  // native/rune-highlights-ffi
  "t3_hl_supports_lang",
  "t3_hl_tokenize_json",
  "t3_hl_free",
  "t3_md_render_json",
  "t3_md_render_ast_json",
  "t3_tty_winsize",
  "t3_tty_cell_aspect",
  "t3_img_info",
  "t3_img_decode",
  "t3_img_from_rgba",
  "t3_img_dimensions",
  "t3_img_resize",
  "t3_img_encode_png",
  "t3_img_encode_jpeg",
  "t3_img_free",
  "t3_img_free_bytes",
  // native/ghostty-vt-ffi
  "t3_vt_new",
  "t3_vt_free",
  "t3_vt_resize",
  "t3_vt_feed",
  "t3_vt_scroll_viewport",
  "t3_vt_snapshot_json",
  "t3_vt_free_snapshot",
] as const;
