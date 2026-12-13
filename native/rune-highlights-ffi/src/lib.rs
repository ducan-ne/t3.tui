use rune_highlights::{Highlighter, Lang, Token};
use std::fmt::Write as _;
use std::ops::Range;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;
use std::slice;
use std::str;

mod image;
mod markdown;
mod markdown_ast;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TokenStyle {
    fg: Option<&'static str>,
    bold: bool,
    italic: bool,
    underline: bool,
}

impl TokenStyle {
    const PLAIN: TokenStyle = TokenStyle {
        fg: None,
        bold: false,
        italic: false,
        underline: false,
    };
}

const fn style(fg: &'static str) -> TokenStyle {
    TokenStyle {
        fg: Some(fg),
        bold: false,
        italic: false,
        underline: false,
    }
}

const fn styled(fg: &'static str, bold: bool, italic: bool, underline: bool) -> TokenStyle {
    TokenStyle {
        fg: Some(fg),
        bold,
        italic,
        underline,
    }
}

/// A dark terminal palette in the spirit of GitHub Dark, keyed by the Zed capture
/// names emitted by `rune-highlights`.
fn style_for(token: Token) -> TokenStyle {
    let name = token.name();
    match name {
        "attribute" | "attribute.jsx" => style("#79c0ff"),
        "boolean" | "constant" | "constant.builtin" => style("#79c0ff"),
        "comment" | "comment.doc" => styled("#8b949e", false, true, false),
        "constructor" => style("#ffa657"),
        "diff.minus" => style("#ffa198"),
        "diff.plus" => style("#7ee787"),
        "embedded" => style("#d2a8ff"),
        "emphasis" => styled("#c9d1d9", false, true, false),
        "emphasis.strong" => styled("#c9d1d9", true, false, false),
        "function" | "function.definition" | "function.method" => style("#d2a8ff"),
        "label" => style("#79c0ff"),
        "namespace" => style("#ffa657"),
        "number" => style("#79c0ff"),
        "operator" => style("#ff7b72"),
        "predictive" | "hint" => styled("#8b949e", false, true, false),
        "preproc" => style("#ff7b72"),
        "primary" => style("#79c0ff"),
        "property" | "property.json_key" => style("#79c0ff"),
        "punctuation"
        | "punctuation.bracket"
        | "punctuation.bracket.html"
        | "punctuation.bracket.jsx"
        | "punctuation.delimiter"
        | "punctuation.delimiter.html"
        | "punctuation.delimiter.jsx"
        | "punctuation.list_marker"
        | "punctuation.markup"
        | "punctuation.special" => style("#8b949e"),
        "selector" | "selector.class" | "selector.id" | "selector.pseudo" => style("#7ee787"),
        "string" => style("#a5d6ff"),
        "string.escape" | "string.regex" | "string.special" | "string.special.symbol" => {
            style("#79c0ff")
        }
        "tag" | "tag.doctype" | "tag.jsx" | "tag.component.jsx" => style("#7ee787"),
        "text.literal" => style("#a5d6ff"),
        "title" => styled("#d2a8ff", true, false, false),
        "type" | "type.builtin" | "type.class" | "type.jsdoc" => style("#ffa657"),
        "variable.parameter" => styled("#c9d1d9", false, true, false),
        "variable.special" | "variable.jsdoc" => style("#79c0ff"),
        "enum" | "variant" => style("#ffa657"),
        "keyword.jsdoc" => styled("#ff7b72", false, true, false),
        "link_text" => styled("#a5d6ff", false, false, true),
        "link_uri" => styled("#79c0ff", false, false, true),
        _ if name.starts_with("keyword") => style("#ff7b72"),
        _ => TokenStyle::PLAIN,
    }
}

pub(crate) fn normalize_line_endings(input: &str) -> String {
    if !input.contains('\r') {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

pub(crate) fn push_json_string(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{0c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if c <= '\u{1f}' => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn push_token_json(out: &mut String, text: &str, token_style: Option<TokenStyle>) {
    if text.is_empty() {
        return;
    }
    out.push_str("{\"text\":");
    push_json_string(out, text);
    if let Some(token_style) = token_style {
        if let Some(fg) = token_style.fg {
            out.push_str(",\"fg\":");
            push_json_string(out, fg);
        }
        if token_style.bold {
            out.push_str(",\"bold\":true");
        }
        if token_style.italic {
            out.push_str(",\"italic\":true");
        }
        if token_style.underline {
            out.push_str(",\"underline\":true");
        }
    }
    out.push('}');
}

pub(crate) struct HighlightPiece<'a> {
    pub(crate) text: &'a str,
    pub(crate) style: Option<TokenStyle>,
}

fn pieces_for_line<'a>(
    src: &'a str,
    line_start: usize,
    line_end: usize,
    runs: &[(Range<usize>, Token)],
    next_run: &mut usize,
) -> Vec<HighlightPiece<'a>> {
    while *next_run < runs.len() && runs[*next_run].0.end <= line_start {
        *next_run += 1;
    }

    let mut pieces = Vec::new();
    let mut cursor = line_start;
    let mut consumed_until = *next_run;
    let mut run_index = *next_run;

    while run_index < runs.len() {
        let (range, token) = &runs[run_index];
        if range.start >= line_end {
            break;
        }

        let end = range.end.min(line_end);
        let start = range.start.max(line_start).max(cursor);
        if start > cursor {
            pieces.push(HighlightPiece {
                text: &src[cursor..start],
                style: None,
            });
        }
        if end > start {
            pieces.push(HighlightPiece {
                text: &src[start..end],
                style: Some(style_for(*token)),
            });
            cursor = cursor.max(end);
        }

        if range.end > line_end {
            break;
        }
        consumed_until = run_index + 1;
        run_index += 1;
    }

    if cursor < line_end {
        pieces.push(HighlightPiece {
            text: &src[cursor..line_end],
            style: None,
        });
    }
    *next_run = consumed_until;
    pieces
}

pub(crate) fn highlight_piece_lines<'a>(
    src: &'a str,
    runs: &[(Range<usize>, Token)],
) -> Vec<Vec<HighlightPiece<'a>>> {
    let mut lines = Vec::new();
    let mut line_start = 0usize;
    let mut next_run = 0usize;

    loop {
        let line_end = src[line_start..]
            .find('\n')
            .map_or(src.len(), |offset| line_start + offset);
        lines.push(pieces_for_line(
            src,
            line_start,
            line_end,
            runs,
            &mut next_run,
        ));
        if line_end == src.len() {
            break;
        }
        line_start = line_end + 1;
    }
    lines
}

fn serialize_lines(src: &str, runs: &[(Range<usize>, Token)]) -> String {
    let lines = highlight_piece_lines(src, runs);
    let mut out = String::with_capacity(src.len() + runs.len() * 40 + 2);
    out.push('[');
    for (line_index, line) in lines.iter().enumerate() {
        if line_index > 0 {
            out.push(',');
        }
        out.push('[');
        let mut first = true;
        for piece in line {
            if piece.text.is_empty() {
                continue;
            }
            if !first {
                out.push(',');
            }
            first = false;
            push_token_json(&mut out, piece.text, piece.style);
        }
        out.push(']');
    }
    out.push(']');
    out
}

/// Highlights already-normalized source for terminal Markdown code blocks.
pub(crate) fn highlight_lines<'a>(
    code: &'a str,
    lang_name: &str,
) -> Option<Vec<Vec<HighlightPiece<'a>>>> {
    let lang = Lang::from_name(lang_name)?;
    if lang == Lang::PLAIN {
        return Some(highlight_piece_lines(code, &[]));
    }
    let mut highlighter = Highlighter::new();
    let runs = highlighter.highlight(lang, code);
    Some(highlight_piece_lines(code, &runs))
}

fn tokenize_json(code: &str, lang_name: &str) -> Option<String> {
    let lang = Lang::from_name(lang_name)?;
    let normalized = normalize_line_endings(code);
    if lang == Lang::PLAIN {
        return Some(serialize_lines(&normalized, &[]));
    }
    let mut highlighter = Highlighter::new();
    let runs = highlighter.highlight(lang, &normalized);
    Some(serialize_lines(&normalized, &runs))
}

#[repr(C)]
struct Winsize {
    ws_row: u16,
    ws_col: u16,
    ws_xpixel: u16,
    ws_ypixel: u16,
}

#[cfg(target_os = "macos")]
const TIOCGWINSZ: usize = 0x4008_7468;
#[cfg(target_os = "linux")]
const TIOCGWINSZ: usize = 0x5413;
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
const TIOCGWINSZ: usize = 0;

unsafe extern "C" {
    fn ioctl(fd: i32, request: usize, ...) -> i32;
}

/// Reads the terminal size for a file descriptor through POSIX `ioctl(TIOCGWINSZ)`.
/// Returns 1 after writing columns and rows, or 0 for invalid descriptors and non-TTYs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_tty_winsize(fd: i32, out_cols: *mut u16, out_rows: *mut u16) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        if fd < 0 || out_cols.is_null() || out_rows.is_null() || TIOCGWINSZ == 0 {
            return 0;
        }
        let mut winsize = Winsize {
            ws_row: 0,
            ws_col: 0,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        let result = unsafe { ioctl(fd, TIOCGWINSZ, &mut winsize as *mut Winsize) };
        if result != 0 {
            return 0;
        }
        unsafe {
            *out_cols = winsize.ws_col;
            *out_rows = winsize.ws_row;
        }
        1
    }))
    .unwrap_or(0)
}

fn cell_aspect_from_winsize(winsize: &Winsize) -> f64 {
    if winsize.ws_col == 0
        || winsize.ws_row == 0
        || winsize.ws_xpixel == 0
        || winsize.ws_ypixel == 0
    {
        return 0.0;
    }
    let cell_w = winsize.ws_xpixel as f64 / winsize.ws_col as f64;
    let cell_h = winsize.ws_ypixel as f64 / winsize.ws_row as f64;
    if cell_w <= 0.0 || cell_h <= 0.0 {
        return 0.0;
    }
    (cell_h / cell_w).clamp(1.4, 3.2)
}

/// Returns the terminal cell pixel aspect ratio (`cell_height / cell_width`, clamped to
/// `1.4..=3.2`) for `fd` via POSIX `ioctl(TIOCGWINSZ)`, or `0.0` when unavailable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_tty_cell_aspect(fd: i32) -> f64 {
    catch_unwind(AssertUnwindSafe(|| {
        if fd < 0 || TIOCGWINSZ == 0 {
            return 0.0;
        }
        let mut winsize = Winsize {
            ws_row: 0,
            ws_col: 0,
            ws_xpixel: 0,
            ws_ypixel: 0,
        };
        let result = unsafe { ioctl(fd, TIOCGWINSZ, &mut winsize as *mut Winsize) };
        if result != 0 {
            return 0.0;
        }
        cell_aspect_from_winsize(&winsize)
    }))
    .unwrap_or(0.0)
}

/// Reads a raw UTF-8 slice for immediate use. The returned borrow must not outlive the call site.
unsafe fn utf8_from_raw<'a>(data: *const u8, len: usize) -> Option<&'a str> {
    if len == 0 {
        return Some("");
    }
    if data.is_null() {
        return None;
    }
    let bytes = unsafe { slice::from_raw_parts(data, len) };
    str::from_utf8(bytes).ok()
}

/// Returns 1 when `rune-highlights` has a lexer for the language name or alias, otherwise 0.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_hl_supports_lang(lang_ptr: *const u8, lang_len: usize) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        let Some(lang) = (unsafe { utf8_from_raw(lang_ptr, lang_len) }) else {
            return 0;
        };
        if Lang::from_name(lang).is_some() {
            1
        } else {
            0
        }
    }))
    .unwrap_or(0)
}

/// Tokenizes UTF-8 source into UTF-8 JSON encoded HighlightedTokenSpan[][].
///
/// The returned buffer is owned by the caller and must be released exactly once with
/// `t3_hl_free(ptr, len)`, where `len` is the value written to `out_len` by this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_hl_tokenize_json(
    code_ptr: *const u8,
    code_len: usize,
    lang_ptr: *const u8,
    lang_len: usize,
    out_len: *mut usize,
) -> *mut u8 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if out_len.is_null() {
            return None;
        }
        let code = unsafe { utf8_from_raw(code_ptr, code_len) }?;
        let lang = unsafe { utf8_from_raw(lang_ptr, lang_len) }?;
        let json = tokenize_json(code, lang)?;
        let boxed = json.into_bytes().into_boxed_slice();
        let len = boxed.len();
        let out = Box::into_raw(boxed) as *mut u8;
        unsafe { *out_len = len };
        Some(out)
    }));

    match result {
        Ok(Some(out)) => out,
        _ => ptr::null_mut(),
    }
}

/// Renders UTF-8 Markdown into UTF-8 JSON encoded RenderedTerminalLine[].
///
/// `columns` is the terminal cell width for word wrapping and table layout. When `streaming`
/// is non-zero, incomplete inline markup and table/code tails are stabilized before parsing.
/// The returned buffer is owned by the caller and must be released exactly once with
/// `t3_hl_free(ptr, len)`, where `len` is the value written to `out_len` by this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_md_render_json(
    src_ptr: *const u8,
    src_len: usize,
    columns: u32,
    streaming: u8,
    out_len: *mut usize,
) -> *mut u8 {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if out_len.is_null() {
            return None;
        }
        let source = unsafe { utf8_from_raw(src_ptr, src_len) }?;
        let json = markdown::render_markdown_json(source, columns as usize, streaming != 0);
        let boxed = json.into_bytes().into_boxed_slice();
        let len = boxed.len();
        let out = Box::into_raw(boxed) as *mut u8;
        unsafe { *out_len = len };
        Some(out)
    }));

    match result {
        Ok(Some(out)) => out,
        _ => ptr::null_mut(),
    }
}

/// Renders UTF-8 Markdown into UTF-8 JSON encoded T3MarkdownAstDocument.
///
/// `columns` is accepted for ABI symmetry with `t3_md_render_json`; the structured AST itself
/// is width-independent. The returned buffer is owned by the caller and must be released exactly
/// once with `t3_hl_free(ptr, len)`, where `len` is the value written to `out_len` by this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_md_render_ast_json(
    src_ptr: *const u8,
    src_len: usize,
    columns: u32,
    streaming: u8,
    out_len: *mut usize,
) -> *mut u8 {
    let _ = columns;
    let result = catch_unwind(AssertUnwindSafe(|| {
        if out_len.is_null() {
            return None;
        }
        let source = unsafe { utf8_from_raw(src_ptr, src_len) }?;
        let json = markdown_ast::render_markdown_ast_json(source, streaming != 0);
        let boxed = json.into_bytes().into_boxed_slice();
        let len = boxed.len();
        let out = Box::into_raw(boxed) as *mut u8;
        unsafe { *out_len = len };
        Some(out)
    }));

    match result {
        Ok(Some(out)) => out,
        _ => ptr::null_mut(),
    }
}

/// Frees a buffer returned by `t3_hl_tokenize_json`, `t3_md_render_json`, or `t3_md_render_ast_json`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn t3_hl_free(data: *mut u8, len: usize) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if data.is_null() || len == 0 {
            return;
        }
        unsafe {
            drop(Box::from_raw(ptr::slice_from_raw_parts_mut(data, len)));
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::collections::BTreeSet;

    fn line_texts(value: &Value) -> Vec<String> {
        value
            .as_array()
            .expect("token lines are an array")
            .iter()
            .map(|line| {
                line.as_array()
                    .expect("line is an array")
                    .iter()
                    .map(|token| token["text"].as_str().expect("token text is a string"))
                    .collect::<String>()
            })
            .collect()
    }

    fn colors(value: &Value) -> BTreeSet<String> {
        value
            .as_array()
            .expect("token lines are an array")
            .iter()
            .flat_map(|line| line.as_array().expect("line is an array").iter())
            .filter_map(|token| token["fg"].as_str().map(str::to_owned))
            .collect()
    }

    fn assert_real_multicolor_tokens(lang: &str, code: &str) {
        let json = tokenize_json(code, lang).unwrap_or_else(|| panic!("{lang} should tokenize"));
        let value: Value = serde_json::from_str(&json).expect("token JSON is valid");
        let expected_lines: Vec<String> = code.split('\n').map(str::to_owned).collect();
        assert_eq!(
            line_texts(&value),
            expected_lines,
            "{lang} preserves every line"
        );
        let colors = colors(&value);
        assert!(
            colors.len() >= 2,
            "{lang} should use multiple colors, got {colors:?} from {json}"
        );
        assert!(
            colors.iter().all(|color| {
                color.len() == 7
                    && color.starts_with('#')
                    && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            }),
            "{lang} colors are #rrggbb: {colors:?}"
        );
    }

    #[test]
    fn tokenizes_typescript_rust_json_and_bash_with_real_colors() {
        assert_real_multicolor_tokens(
            "typescript",
            "const answer: number = 42;\nexport default answer;",
        );
        assert_real_multicolor_tokens(
            "rust",
            "fn main() {\n    let msg = \"hi\";\n    println!(\"{msg}\");\n}",
        );
        assert_real_multicolor_tokens("json", "{\n  \"name\": \"t3\",\n  \"enabled\": true\n}");
        assert_real_multicolor_tokens(
            "bash",
            "#!/usr/bin/env bash\nname=\"world\"\necho \"$name\"",
        );
    }

    #[test]
    fn unsupported_language_returns_none() {
        assert_eq!(tokenize_json("x = 1", "not-a-real-language"), None);
    }

    #[test]
    fn crlf_input_is_normalized_to_lines() {
        let json = tokenize_json("const x = 1;\r\n// done\r\n", "ts").unwrap();
        let value: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(line_texts(&value), vec!["const x = 1;", "// done", ""]);
    }

    #[test]
    fn c_abi_round_trips_json_and_frees_it() {
        let code = "const x: number = 1;";
        let lang = "typescript";
        let mut out_len = 0usize;
        let out = unsafe {
            t3_hl_tokenize_json(
                code.as_ptr(),
                code.len(),
                lang.as_ptr(),
                lang.len(),
                &mut out_len,
            )
        };
        assert!(!out.is_null());
        assert!(out_len > 0);
        let json_bytes = unsafe { slice::from_raw_parts(out, out_len) };
        let json = str::from_utf8(json_bytes).unwrap();
        let value: Value = serde_json::from_str(json).unwrap();
        assert_eq!(line_texts(&value), vec![code]);
        unsafe { t3_hl_free(out, out_len) };
    }

    #[test]
    fn c_abi_reports_support_and_null_for_unsupported() {
        let supported = "TypeScript";
        let unsupported = "not-a-real-language";
        assert_eq!(
            unsafe { t3_hl_supports_lang(supported.as_ptr(), supported.len()) },
            1
        );
        assert_eq!(
            unsafe { t3_hl_supports_lang(unsupported.as_ptr(), unsupported.len()) },
            0
        );

        let code = "x";
        let mut out_len = 0usize;
        let out = unsafe {
            t3_hl_tokenize_json(
                code.as_ptr(),
                code.len(),
                unsupported.as_ptr(),
                unsupported.len(),
                &mut out_len,
            )
        };
        assert!(out.is_null());
    }

    #[test]
    fn markdown_c_abi_round_trips_json_and_frees_it() {
        let source = "# Hi\n\n- [x] done\n\n```ts\nconst x: number = 1;\n```";
        let mut out_len = 0usize;
        let out = unsafe { t3_md_render_json(source.as_ptr(), source.len(), 72, 0, &mut out_len) };
        assert!(!out.is_null());
        assert!(out_len > 0);
        let json_bytes = unsafe { slice::from_raw_parts(out, out_len) };
        let json = str::from_utf8(json_bytes).unwrap();
        let value: Value = serde_json::from_str(json).unwrap();
        let text = value
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|line| line.as_array().unwrap().iter())
            .filter_map(|span| span["text"].as_str())
            .collect::<String>();
        assert!(text.contains("Hi"));
        assert!(text.contains("☑ done"));
        assert!(text.contains("const x: number = 1;"));
        assert!(
            json.contains("\"fg\""),
            "fenced code carries syntax colors: {json}"
        );
        unsafe { t3_hl_free(out, out_len) };
    }

    #[test]
    fn markdown_c_abi_rejects_invalid_input_without_crashing() {
        let mut out_len = 0usize;
        let out = unsafe { t3_md_render_json(ptr::null(), 4, 80, 1, &mut out_len) };
        assert!(out.is_null());
        let invalid = [0xffu8, 0xfe];
        let out =
            unsafe { t3_md_render_json(invalid.as_ptr(), invalid.len(), 80, 0, &mut out_len) };
        assert!(out.is_null());
    }

    #[test]
    fn c_abi_rejects_null_input_without_crashing() {
        assert_eq!(unsafe { t3_hl_supports_lang(ptr::null(), 4) }, 0);
        let lang = "rust";
        let mut out_len = 0usize;
        let out =
            unsafe { t3_hl_tokenize_json(ptr::null(), 4, lang.as_ptr(), lang.len(), &mut out_len) };
        assert!(out.is_null());
        unsafe { t3_hl_free(ptr::null_mut(), 0) };
    }

    #[test]
    fn winsize_rejects_invalid_fd_and_null_outputs() {
        let mut cols = 0u16;
        let mut rows = 0u16;
        assert_eq!(unsafe { t3_tty_winsize(-1, &mut cols, &mut rows) }, 0);
        assert_eq!(unsafe { t3_tty_winsize(1, ptr::null_mut(), &mut rows) }, 0);
        assert_eq!(unsafe { t3_tty_winsize(1, &mut cols, ptr::null_mut()) }, 0);
    }

    #[test]
    fn cell_aspect_computes_and_clamps_correctly() {
        assert_eq!(unsafe { t3_tty_cell_aspect(-1) }, 0.0);
        assert_eq!(
            cell_aspect_from_winsize(&Winsize {
                ws_row: 0,
                ws_col: 80,
                ws_xpixel: 1280,
                ws_ypixel: 720,
            }),
            0.0
        );
        assert_eq!(
            cell_aspect_from_winsize(&Winsize {
                ws_row: 24,
                ws_col: 80,
                ws_xpixel: 0,
                ws_ypixel: 720,
            }),
            0.0
        );

        let retina = cell_aspect_from_winsize(&Winsize {
            ws_row: 40,
            ws_col: 120,
            ws_xpixel: 1920,
            ws_ypixel: 1408,
        });
        assert!((retina - 2.2).abs() < 1e-9);

        let clamped_low = cell_aspect_from_winsize(&Winsize {
            ws_row: 10,
            ws_col: 10,
            ws_xpixel: 100,
            ws_ypixel: 110,
        });
        assert_eq!(clamped_low, 1.4);

        let clamped_high = cell_aspect_from_winsize(&Winsize {
            ws_row: 10,
            ws_col: 10,
            ws_xpixel: 100,
            ws_ypixel: 450,
        });
        assert_eq!(clamped_high, 3.2);
    }

    #[test]
    fn markdown_ast_c_abi_round_trips_json_and_frees_it() {
        let source = "# Hi\n\n[link](https://example.com)";
        let mut out_len = 0usize;
        let out =
            unsafe { t3_md_render_ast_json(source.as_ptr(), source.len(), 80, 0, &mut out_len) };
        assert!(!out.is_null());
        assert!(out_len > 0);
        let json_bytes = unsafe { slice::from_raw_parts(out, out_len) };
        let json = str::from_utf8(json_bytes).unwrap();
        let value: Value = serde_json::from_str(json).unwrap();
        assert_eq!(value["blocks"][0]["kind"], "heading");
        assert!(
            value["blocks"][1]["spans"]
                .as_array()
                .unwrap()
                .iter()
                .any(|span| span["href"] == "https://example.com")
        );
        unsafe { t3_hl_free(out, out_len) };
    }

    #[test]
    fn markdown_ast_c_abi_rejects_invalid_input_without_crashing() {
        let mut out_len = 0usize;
        let out = unsafe { t3_md_render_ast_json(ptr::null(), 4, 80, 1, &mut out_len) };
        assert!(out.is_null());
        let invalid = [0xffu8, 0xfe];
        let out =
            unsafe { t3_md_render_ast_json(invalid.as_ptr(), invalid.len(), 80, 0, &mut out_len) };
        assert!(out.is_null());
    }
}
