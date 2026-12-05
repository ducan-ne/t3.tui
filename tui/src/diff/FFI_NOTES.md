# Native Highlighting & Diagrams (`rune-highlights` / `rune-mermaid`) for Porffor

## Goal

Keep `tui/src/diff/` 100% free of WebAssembly and regex fallback tokenizers so the entire T3 Code TUI compiles into a single small (~11 MB) native binary via **Rolldown → Porffor**, while getting full tree-sitter / Rune syntax highlighting (and optional Mermaid diagram rendering) by statically linking Rust crates from [`anomalyco/rune`](https://github.com/anomalyco/rune):

- `crates/rune-highlights` — fast syntax highlighting engine.
- `crates/rune-mermaid` — optional vector/ASCII diagram layout.

## Boundary

`tui/src/diff/highlighter.ts` exposes a single clean backend contract:

```ts
export interface HighlightBackend {
  readonly name: string;
  tokenizeToLines(
    code: string,
    lang: string | undefined,
  ): readonly (readonly HighlightedTokenSpan[])[] | null;
}
```

When no native backend is loaded (or a language is unsupported), `createCachedHighlighter()` renders clean plain code lines (no heuristic regex tokenizer).

## Native Static Archive Design (`native/rune-highlights-ffi/`)

1. Create a thin Rust `staticlib` crate wrapping `rune-highlights` (pinned to `anomalyco/rune` `dev` rev) exporting a flat C ABI:
   ```c
   typedef struct {
     uint32_t byte_start;
     uint32_t byte_end;
     uint32_t rgba;      // 0xRRGGBBAA
     uint8_t  flags;     // bit0=bold, bit1=italic, bit2=underline
   } t3_hl_span_t;

   int32_t t3_hl_tokenize(
     const uint8_t *lang_ptr, size_t lang_len,
     const uint8_t *code_ptr, size_t code_len,
     t3_hl_span_t *out_spans, size_t out_cap,
     size_t *out_count
   );
   ```
2. Build `librune_highlights_ffi.a` via `cargo build --release` (target `aarch64-apple-darwin` / host).
3. Link into the **Porffor** native binary (or load via `bun:ffi` / `node:ffi` in Bun/Node dev mode!) behind `createRuneHighlightBackend()`, then pass it to `createCachedHighlighter({ backend })`.
