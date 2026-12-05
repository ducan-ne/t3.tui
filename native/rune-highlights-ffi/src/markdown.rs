//! Terminal Markdown rendering built on `pulldown-cmark`.
//!
//! Bare-URL scanning and streaming-tail repair adapt the MIT-licensed text-only ideas in
//! `rune-kit`'s Markdown implementation, without any UI, GPU, or font dependency.

use pulldown_cmark::{Alignment, CodeBlockKind, Event, Options, Parser, Tag, TagEnd};
use std::iter::Peekable;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::{HighlightPiece, TokenStyle, highlight_lines, push_json_string};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Role {
    #[default]
    Default,
    Heading,
    Muted,
    Code,
    Link,
    Accent,
    Success,
    Warning,
    Quote,
    TableBorder,
}

impl Role {
    fn as_str(self) -> &'static str {
        match self {
            Role::Default => "default",
            Role::Heading => "heading",
            Role::Muted => "muted",
            Role::Code => "code",
            Role::Link => "link",
            Role::Accent => "accent",
            Role::Success => "success",
            Role::Warning => "warning",
            Role::Quote => "quote",
            Role::TableBorder => "table_border",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct SpanStyle {
    fg: Option<&'static str>,
    role: Role,
    bold: bool,
    italic: bool,
    underline: bool,
    strikethrough: bool,
    dim: bool,
}

impl SpanStyle {
    const PLAIN: SpanStyle = SpanStyle {
        fg: None,
        role: Role::Default,
        bold: false,
        italic: false,
        underline: false,
        strikethrough: false,
        dim: false,
    };

    fn role(role: Role) -> SpanStyle {
        SpanStyle {
            role,
            ..SpanStyle::PLAIN
        }
    }
}

#[derive(Clone, Debug)]
struct Piece {
    text: String,
    style: SpanStyle,
}

impl Piece {
    fn new(text: impl Into<String>, style: SpanStyle) -> Piece {
        Piece {
            text: text.into(),
            style,
        }
    }
}

#[derive(Debug)]
enum Block {
    Paragraph(Vec<Piece>),
    Heading(Vec<Piece>),
    Code {
        code: String,
        lang: Option<String>,
    },
    Rule,
    Quote(Vec<Block>),
    List {
        ordered: bool,
        start: u64,
        items: Vec<Vec<Block>>,
    },
    Table {
        alignments: Vec<Alignment>,
        header: Vec<Vec<Piece>>,
        rows: Vec<Vec<Vec<Piece>>>,
    },
    FootnoteDefinition {
        label: String,
        blocks: Vec<Block>,
    },
}

type MarkdownEvents<'a> = Peekable<Parser<'a>>;

#[derive(Clone, Copy, Debug, Default)]
struct InlineState {
    bold: bool,
    italic: bool,
    strike: bool,
    code: bool,
    link: bool,
}

impl InlineState {
    fn style(self) -> SpanStyle {
        let mut style = if self.link {
            SpanStyle {
                role: Role::Link,
                underline: true,
                ..SpanStyle::PLAIN
            }
        } else if self.code {
            SpanStyle::role(Role::Code)
        } else {
            SpanStyle::PLAIN
        };
        style.bold = self.bold;
        style.italic = self.italic;
        style.strikethrough = self.strike;
        style
    }
}

pub(crate) fn parser_options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_GFM
}

fn push_piece(pieces: &mut Vec<Piece>, text: impl Into<String>, style: SpanStyle) {
    let text = text.into();
    if text.is_empty() {
        return;
    }
    if let Some(last) = pieces.last_mut()
        && last.style == style
    {
        last.text.push_str(&text);
        return;
    }
    pieces.push(Piece::new(text, style));
}

pub(crate) fn is_loose_inline(event: &Event<'_>) -> bool {
    matches!(
        event,
        Event::Text(_)
            | Event::Code(_)
            | Event::InlineMath(_)
            | Event::DisplayMath(_)
            | Event::InlineHtml(_)
            | Event::FootnoteReference(_)
            | Event::SoftBreak
            | Event::HardBreak
            | Event::TaskListMarker(_)
            | Event::Start(
                Tag::Emphasis
                    | Tag::Strong
                    | Tag::Strikethrough
                    | Tag::Superscript
                    | Tag::Subscript
                    | Tag::Link { .. }
                    | Tag::Image { .. }
            )
    )
}

fn parse_inline_scope(
    events: &mut MarkdownEvents<'_>,
    end: &TagEnd,
    state: InlineState,
) -> Vec<Piece> {
    let mut pieces = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::End(tag) if &tag == end => break,
            event => handle_inline_event(event, events, state, &mut pieces),
        }
    }
    finish_pieces(pieces)
}

fn handle_inline_event(
    event: Event<'_>,
    events: &mut MarkdownEvents<'_>,
    state: InlineState,
    pieces: &mut Vec<Piece>,
) {
    let plain = state.style();
    match event {
        Event::Text(text) => push_piece(pieces, text.into_string(), plain),
        Event::Code(code) => {
            let mut code_state = state;
            code_state.code = true;
            push_piece(pieces, code.into_string(), code_state.style());
        }
        Event::InlineMath(math) | Event::DisplayMath(math) => {
            push_piece(pieces, math.into_string(), SpanStyle::role(Role::Code));
        }
        Event::InlineHtml(_) | Event::Html(_) => {}
        Event::FootnoteReference(label) => {
            push_piece(pieces, format!("[^{label}]"), SpanStyle::role(Role::Accent));
        }
        Event::SoftBreak => push_piece(pieces, " ", plain),
        Event::HardBreak => push_piece(pieces, "\n", plain),
        Event::TaskListMarker(checked) => {
            let style = SpanStyle::role(if checked {
                Role::Success
            } else {
                Role::Warning
            });
            push_piece(pieces, if checked { "☑ " } else { "☐ " }, style);
        }
        Event::Start(Tag::Strong) => {
            let mut nested_state = state;
            nested_state.bold = true;
            pieces.extend(parse_inline_scope(events, &TagEnd::Strong, nested_state));
        }
        Event::Start(Tag::Emphasis) => {
            let mut nested_state = state;
            nested_state.italic = true;
            pieces.extend(parse_inline_scope(events, &TagEnd::Emphasis, nested_state));
        }
        Event::Start(Tag::Strikethrough) => {
            let mut nested_state = state;
            nested_state.strike = true;
            pieces.extend(parse_inline_scope(
                events,
                &TagEnd::Strikethrough,
                nested_state,
            ));
        }
        Event::Start(Tag::Superscript) => {
            pieces.extend(parse_inline_scope(events, &TagEnd::Superscript, state));
        }
        Event::Start(Tag::Subscript) => {
            pieces.extend(parse_inline_scope(events, &TagEnd::Subscript, state));
        }
        Event::Start(Tag::Link { .. }) => {
            let mut nested_state = state;
            nested_state.link = true;
            pieces.extend(parse_inline_scope(events, &TagEnd::Link, nested_state));
        }
        Event::Start(Tag::Image { .. }) => {
            pieces.extend(parse_inline_scope(events, &TagEnd::Image, state));
        }
        _ => {}
    }
}

fn parse_tight_paragraph(first: Event<'_>, events: &mut MarkdownEvents<'_>) -> Vec<Piece> {
    let mut pieces = Vec::new();
    handle_inline_event(first, events, InlineState::default(), &mut pieces);
    while matches!(events.peek(), Some(event) if is_loose_inline(event)) {
        let Some(event) = events.next() else { break };
        handle_inline_event(event, events, InlineState::default(), &mut pieces);
    }
    finish_pieces(pieces)
}

fn parse_code_block(events: &mut MarkdownEvents<'_>, kind: CodeBlockKind<'_>) -> Block {
    let lang = match kind {
        CodeBlockKind::Indented => None,
        CodeBlockKind::Fenced(info) => {
            let mut first = info.trim().split_whitespace().next().unwrap_or("");
            if let Some(inner) = first
                .strip_prefix('{')
                .and_then(|text| text.strip_suffix('}'))
            {
                first = inner;
            }
            first = first.strip_prefix('.').unwrap_or(first);
            (!first.is_empty()).then(|| first.to_owned())
        }
    };
    let mut code = String::new();
    while let Some(event) = events.next() {
        match event {
            Event::Text(text) | Event::Html(text) => code.push_str(&text),
            Event::End(TagEnd::CodeBlock) => break,
            _ => {}
        }
    }
    Block::Code { code, lang }
}

fn parse_list(events: &mut MarkdownEvents<'_>, start: Option<u64>) -> Block {
    let mut items = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::Start(Tag::Item) => {
                items.push(parse_blocks(events, Some(TagEnd::Item)));
            }
            Event::End(TagEnd::List(_)) => break,
            _ => {}
        }
    }
    Block::List {
        ordered: start.is_some(),
        start: start.unwrap_or(1),
        items,
    }
}

fn parse_table(events: &mut MarkdownEvents<'_>, alignments: Vec<Alignment>) -> Block {
    let mut header = Vec::new();
    let mut rows = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::Start(Tag::TableHead) => {
                while let Some(head_event) = events.next() {
                    match head_event {
                        Event::Start(Tag::TableCell) => {
                            header.push(parse_inline_scope(
                                events,
                                &TagEnd::TableCell,
                                InlineState::default(),
                            ));
                        }
                        Event::End(TagEnd::TableHead) => break,
                        _ => {}
                    }
                }
            }
            Event::Start(Tag::TableRow) => {
                let mut row = Vec::new();
                while let Some(row_event) = events.next() {
                    match row_event {
                        Event::Start(Tag::TableCell) => {
                            row.push(parse_inline_scope(
                                events,
                                &TagEnd::TableCell,
                                InlineState::default(),
                            ));
                        }
                        Event::End(TagEnd::TableRow) => break,
                        _ => {}
                    }
                }
                rows.push(row);
            }
            Event::End(TagEnd::Table) => break,
            _ => {}
        }
    }
    Block::Table {
        alignments,
        header,
        rows,
    }
}

fn skip_until(events: &mut MarkdownEvents<'_>, end: TagEnd) {
    for event in events.by_ref() {
        if matches!(event, Event::End(tag) if tag == end) {
            break;
        }
    }
}

fn parse_blocks(events: &mut MarkdownEvents<'_>, end: Option<TagEnd>) -> Vec<Block> {
    let mut blocks = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::End(tag) if end.as_ref() == Some(&tag) => break,
            Event::Start(tag @ Tag::Paragraph) => {
                let end_tag = tag.to_end();
                let pieces = parse_inline_scope(events, &end_tag, InlineState::default());
                blocks.push(Block::Paragraph(pieces));
            }
            Event::Start(tag @ Tag::Heading { .. }) => {
                let end_tag = tag.to_end();
                let pieces = parse_inline_scope(events, &end_tag, InlineState::default());
                blocks.push(Block::Heading(pieces));
            }
            Event::Start(Tag::CodeBlock(kind)) => blocks.push(parse_code_block(events, kind)),
            Event::Start(tag @ Tag::BlockQuote(_)) => {
                let end_tag = tag.to_end();
                blocks.push(Block::Quote(parse_blocks(events, Some(end_tag))));
            }
            Event::Start(Tag::List(start)) => blocks.push(parse_list(events, start)),
            Event::Start(Tag::Table(alignments)) => blocks.push(parse_table(events, alignments)),
            Event::Start(Tag::FootnoteDefinition(label)) => {
                blocks.push(Block::FootnoteDefinition {
                    label: label.into_string(),
                    blocks: parse_blocks(events, Some(TagEnd::FootnoteDefinition)),
                });
            }
            Event::Start(tag @ Tag::HtmlBlock) => skip_until(events, tag.to_end()),
            Event::Rule => blocks.push(Block::Rule),
            event if is_loose_inline(&event) => {
                blocks.push(Block::Paragraph(parse_tight_paragraph(event, events)));
            }
            _ => {}
        }
    }
    blocks
}

fn parse_document(source: &str) -> Vec<Block> {
    let parser = Parser::new_ext(source, parser_options());
    let mut events = parser.peekable();
    parse_blocks(&mut events, None)
}

// --- Bare GFM autolinks (adapted from rune-kit's text-only scanner) ---

fn valid_autolink_prev(before: &str, is_www: bool) -> bool {
    if before.ends_with("](") || before.ends_with("](<") {
        return false;
    }
    let Some(&prev) = before.as_bytes().last() else {
        return true;
    };
    if is_www {
        !prev.is_ascii_alphanumeric() && !matches!(prev, b'_' | b'.' | b'@' | b'/')
    } else {
        !prev.is_ascii_alphanumeric()
    }
}

fn is_url_terminator(c: char) -> bool {
    c.is_whitespace()
        || c.is_control()
        || matches!(
            c,
            '<' | '>'
                | '"'
                | '\u{3001}'
                | '\u{3002}'
                | '\u{3008}'..='\u{3011}'
                | '\u{3014}'..='\u{301F}'
                | '\u{FF01}'
                | '\u{FF02}'
                | '\u{FF07}'
                | '\u{FF08}'
                | '\u{FF09}'
                | '\u{FF0C}'
                | '\u{FF0E}'
                | '\u{FF1A}'
                | '\u{FF1B}'
                | '\u{FF1C}'
                | '\u{FF1E}'
                | '\u{FF1F}'
                | '\u{FF3B}'
                | '\u{FF3D}'
                | '\u{FF5B}'
                | '\u{FF5D}'
                | '\u{FF5E}'
                | '\u{FF5F}'
                | '\u{FF60}'
                | '\u{FF61}'..='\u{FF64}'
                | '\u{00AB}'
                | '\u{00BB}'
                | '\u{200B}'
                | '\u{2014}'
                | '\u{2018}'
                | '\u{2019}'
                | '\u{201A}'
                | '\u{201C}'
                | '\u{201D}'
                | '\u{201E}'
                | '\u{2026}'
                | '\u{2039}'
                | '\u{203A}'
        )
}

fn trim_gfm_autolink(text: &str, start: usize, prefix_len: usize, end: &mut usize) {
    loop {
        let slice = &text[start..*end];
        if slice.len() <= prefix_len {
            break;
        }
        let Some(last) = slice.chars().next_back() else {
            break;
        };
        if matches!(
            last,
            '?' | '!' | '.' | ',' | ':' | '*' | '_' | '~' | '\'' | '"'
        ) {
            *end -= last.len_utf8();
            continue;
        }
        if let Some(open) = match last {
            ')' => Some(b'('),
            ']' => Some(b'['),
            '}' => Some(b'{'),
            _ => None,
        } {
            let close = last as u8;
            let body = &slice[prefix_len..];
            let opens = body.bytes().filter(|&b| b == open).count();
            let closes = body.bytes().filter(|&b| b == close).count();
            if closes > opens {
                *end -= 1;
                continue;
            }
            break;
        }
        if last == ';' {
            let before_semi = &slice[..slice.len() - 1];
            if let Some(amp) = before_semi.rfind('&') {
                let entity = &before_semi[amp + 1..];
                if !entity.is_empty()
                    && entity.bytes().all(|b| b.is_ascii_alphanumeric())
                    && amp >= prefix_len
                {
                    *end = start + amp;
                    continue;
                }
            }
            *end -= 1;
            continue;
        }
        break;
    }
}

fn valid_autolink_domain(after_prefix: &str, is_www: bool) -> bool {
    let host_end = after_prefix
        .find(['/', '?', '#'])
        .unwrap_or(after_prefix.len());
    let mut host = &after_prefix[..host_end];
    if let Some((h, port)) = host.rsplit_once(':')
        && !port.is_empty()
        && port.bytes().all(|b| b.is_ascii_digit())
    {
        host = h;
    }
    if host.is_empty()
        || !host.as_bytes()[0].is_ascii_alphanumeric()
        || host.ends_with('.')
        || host.ends_with('-')
        || !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return false;
    }
    if is_www && !host.contains('.') {
        return false;
    }
    let segments: Vec<&str> = host.split('.').collect();
    if segments.iter().any(|s| s.is_empty()) {
        return false;
    }
    if segments.len() >= 2
        && segments[segments.len() - 2..]
            .iter()
            .any(|s| s.contains('_'))
    {
        return false;
    }
    true
}

pub(crate) fn scan_bare_urls(text: &str, out: &mut Vec<(usize, usize)>) {
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        let (prefix_len, is_www) = if rest
            .get(..8)
            .is_some_and(|s| s.eq_ignore_ascii_case("https://"))
        {
            (8, false)
        } else if rest
            .get(..7)
            .is_some_and(|s| s.eq_ignore_ascii_case("http://"))
        {
            (7, false)
        } else if rest.starts_with("www.") {
            (4, true)
        } else {
            i += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        if !valid_autolink_prev(&text[..i], is_www) {
            i += prefix_len;
            continue;
        }
        let raw_len = rest.find(is_url_terminator).unwrap_or(rest.len());
        let mut end = i + raw_len;
        trim_gfm_autolink(text, i, prefix_len, &mut end);
        let matched = &text[i..end];
        if valid_autolink_domain(&matched[prefix_len..], is_www) {
            out.push((i, end));
            i = end;
        } else {
            i += prefix_len;
        }
    }
}

fn autolink_piece(piece: &Piece) -> Vec<Piece> {
    if matches!(piece.style.role, Role::Code | Role::Link)
        || (!piece.text.contains("://") && !piece.text.contains("www."))
    {
        return vec![piece.clone()];
    }
    let mut links = Vec::new();
    scan_bare_urls(&piece.text, &mut links);
    if links.is_empty() {
        return vec![piece.clone()];
    }
    let mut out = Vec::new();
    let mut cursor = 0usize;
    for (start, end) in links {
        if start > cursor {
            out.push(Piece::new(&piece.text[cursor..start], piece.style));
        }
        let mut link = piece.style;
        link.role = Role::Link;
        link.underline = true;
        out.push(Piece::new(&piece.text[start..end], link));
        cursor = end;
    }
    if cursor < piece.text.len() {
        out.push(Piece::new(&piece.text[cursor..], piece.style));
    }
    out
}

fn finish_pieces(pieces: Vec<Piece>) -> Vec<Piece> {
    let mut merged: Vec<Piece> = Vec::new();
    for piece in pieces {
        push_piece(&mut merged, piece.text, piece.style);
    }
    let mut out = Vec::new();
    for piece in &merged {
        out.extend(autolink_piece(piece));
    }
    out
}

// --- Streaming-tail stabilization (adapted from rune-kit's streaming ideas) ---

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TailScope {
    Para,
    Cell,
}

#[derive(Debug)]
struct TailPatch {
    cut: usize,
    closers: String,
}

#[derive(Debug)]
struct OpenMarker {
    at: usize,
    ch: u8,
    n: usize,
}

fn run_len(bytes: &[u8], i: usize) -> usize {
    bytes[i..].iter().take_while(|&&c| c == bytes[i]).count()
}

fn closing_ticks(bytes: &[u8], mut from: usize, n: usize) -> Option<usize> {
    while from < bytes.len() {
        if bytes[from] != b'`' {
            from += 1;
            continue;
        }
        let len = run_len(bytes, from);
        if len == n {
            return Some(from);
        }
        from += len;
    }
    None
}

fn space(c: Option<char>) -> bool {
    c.is_none_or(char::is_whitespace)
}

fn punct(c: Option<char>) -> bool {
    c.is_some_and(|c| !c.is_alphanumeric() && !c.is_whitespace())
}

fn word_start(before: Option<char>) -> bool {
    space(before) || punct(before)
}

fn flanks(ch: u8, before: Option<char>, after: char) -> (bool, bool) {
    let after = Some(after);
    let left = !space(after) && (!punct(after) || word_start(before));
    let right = !space(before) && (!punct(before) || word_start(after));
    match ch {
        b'_' => (
            left && (!right || punct(before)),
            right && (!left || punct(after)),
        ),
        _ => (left && word_start(before), right),
    }
}

fn url_at(run: &str, i: usize) -> bool {
    let rest = &run[i..];
    (rest.starts_with("https://") || rest.starts_with("http://") || rest.starts_with("www."))
        && run[..i]
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || "(<[".contains(c))
}

fn close_tail(run: &str, scope: TailScope) -> Option<TailPatch> {
    if run.is_empty() {
        return None;
    }
    let bytes = run.as_bytes();
    let mut stack: Vec<OpenMarker> = Vec::new();
    let mut code: Option<(usize, usize)> = None;
    let mut cut = run.len();
    let mut i = 0usize;

    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                if bytes.get(i + 1).is_some_and(|b| b.is_ascii_punctuation()) {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            b'|' if scope == TailScope::Cell => {
                stack.clear();
                i += 1;
            }
            b'`' => {
                let n = run_len(bytes, i);
                match closing_ticks(bytes, i + n, n) {
                    Some(j) => i = j + n,
                    None => {
                        code = Some((i, n));
                        break;
                    }
                }
            }
            b'!' if i + 1 == bytes.len() && word_start(run[..i].chars().next_back()) => {
                cut = i;
                break;
            }
            b'[' if word_start(run[..i].chars().next_back()) => {
                let at = if i > 0 && bytes[i - 1] == b'!' {
                    i - 1
                } else {
                    i
                };
                stack.push(OpenMarker {
                    at,
                    ch: b'[',
                    n: i + 1 - at,
                });
                i += 1;
            }
            b']' => {
                let Some(p) = stack.iter().rposition(|o| o.ch == b'[') else {
                    i += 1;
                    continue;
                };
                match bytes.get(i + 1) {
                    None => {
                        cut = i;
                        break;
                    }
                    Some(b'(') => match run[i + 2..].find(')') {
                        Some(j) => {
                            stack.truncate(p);
                            i += 2 + j + 1;
                        }
                        None => {
                            stack.truncate(p + 1);
                            let title = run[i + 2..]
                                .split_once(char::is_whitespace)
                                .map(|(_, title)| title.trim_start());
                            stack[p].ch = match title.and_then(|t| t.bytes().next()) {
                                Some(q @ (b'"' | b'\''))
                                    if !title
                                        .is_some_and(|t| t.len() > 1 && t.ends_with(q as char)) =>
                                {
                                    q
                                }
                                _ => b'(',
                            };
                            break;
                        }
                    },
                    _ => {
                        stack.remove(p);
                        i += 1;
                    }
                }
            }
            b'h' | b'w' if url_at(run, i) => {
                i += run[i..].find(char::is_whitespace).unwrap_or(run.len() - i);
            }
            ch @ (b'*' | b'_' | b'~') => {
                let n = run_len(bytes, i);
                let before = run[..i].chars().next_back();
                let Some(after) = run[i + n..].chars().next() else {
                    let may_close = !space(before) && stack.iter().any(|o| o.ch == ch);
                    if word_start(before) || may_close {
                        cut = i;
                    }
                    break;
                };
                if ch == b'~' && n != 2 {
                    i += n;
                    continue;
                }
                let (opens, closes) = flanks(ch, before, after);
                let mut left = n;
                if closes {
                    while left > 0 {
                        let Some(p) = stack.iter().rposition(|o| o.ch == ch) else {
                            break;
                        };
                        let used = stack[p].n.min(left);
                        stack[p].n -= used;
                        left -= used;
                        stack.truncate(if stack[p].n == 0 { p } else { p + 1 });
                    }
                }
                if left > 0 && opens {
                    stack.push(OpenMarker {
                        at: i + n - left,
                        ch,
                        n: left,
                    });
                }
                i += n;
            }
            _ => i += 1,
        }
    }

    if let Some((at, n)) = code {
        let content = run[..cut].trim_end_matches('`').trim_end().len();
        if content <= at + n {
            cut = at;
            code = None;
        } else {
            cut = content;
        }
    }

    if code.is_none() {
        let empty = |open: &OpenMarker, cut: usize| {
            let rest = run.get(open.at + open.n..cut).unwrap_or("").trim_end();
            rest.is_empty() || (open.ch == b'[' && open.n == 1 && (rest == "x" || rest == "X"))
        };
        while let Some(open) = stack.last().filter(|open| empty(open, cut)) {
            cut = open.at;
            stack.pop();
        }
    }

    let mut closers = String::new();
    if let Some((at, n)) = code {
        if run[at + n..cut].starts_with(' ') {
            closers.push(' ');
        }
        closers.extend(std::iter::repeat('`').take(n));
    }
    for open in stack.iter().rev() {
        match open.ch {
            b'[' => closers.push_str("]()"),
            b'(' => closers.push(')'),
            q @ (b'"' | b'\'') => closers.extend([q as char, ')']),
            ch => closers.extend(std::iter::repeat(ch as char).take(open.n)),
        }
    }

    (cut < run.len() || !closers.is_empty()).then_some(TailPatch { cut, closers })
}

fn line_start(source: &str, end: usize) -> usize {
    source[..end].rfind('\n').map_or(0, |i| i + 1)
}

fn piped(line: &str) -> bool {
    line.trim_start().starts_with('|')
}

fn table_delimiter(line: &str) -> bool {
    let trimmed = line.trim();
    !trimmed.is_empty() && trimmed.chars().all(|c| "|:- ".contains(c)) && trimmed.contains('-')
}

fn piped_header_start(body: &str, delimiter_start: usize) -> Option<usize> {
    if delimiter_start == 0 {
        return None;
    }
    let header_end = delimiter_start.checked_sub(1)?;
    let header_start = line_start(body, header_end);
    let header = &body[header_start..header_end];
    if !piped(header) || table_delimiter(header) {
        return None;
    }
    if header_start > 0 {
        let before_end = header_start - 1;
        let before_start = line_start(body, before_end);
        if piped(&body[before_start..before_end]) {
            return None;
        }
    }
    Some(header_start)
}

fn held_table_start(source: &str) -> Option<usize> {
    let body = source.strip_suffix('\n').unwrap_or(source);
    if body.is_empty() {
        return None;
    }
    let open = body.len() == source.len();
    let line = line_start(body, body.len());
    let last = &body[line..];
    if !piped(last) {
        return None;
    }
    if open {
        if table_delimiter(last)
            && let Some(header) = piped_header_start(body, line)
        {
            return Some(header);
        }
        return Some(line);
    }
    if line == 0 {
        return Some(line);
    }
    let previous_end = line - 1;
    let previous_start = line_start(body, previous_end);
    (!piped(&body[previous_start..previous_end])).then_some(line)
}

fn fence_marker(line: &str) -> Option<(u8, usize)> {
    let trimmed = line.trim_start_matches([' ', '\t', '>']);
    let first = trimmed.as_bytes().first().copied()?;
    if first != b'`' && first != b'~' {
        return None;
    }
    let count = trimmed.bytes().take_while(|&b| b == first).count();
    (count >= 3).then_some((first, count))
}

fn inside_unclosed_fence(source: &str) -> bool {
    let mut fence: Option<(u8, usize)> = None;
    for line in source.lines() {
        let Some((first, count)) = fence_marker(line) else {
            continue;
        };
        match fence {
            None => fence = Some((first, count)),
            Some((ch, opening)) if ch == first && count >= opening => fence = None,
            _ => {}
        }
    }
    fence.is_some()
}

fn list_marker_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    let bytes = trimmed.as_bytes();
    if matches!(bytes.first(), Some(b'-' | b'*' | b'+'))
        && bytes.get(1).is_some_and(u8::is_ascii_whitespace)
    {
        return true;
    }
    let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
    digits > 0
        && matches!(bytes.get(digits), Some(b'.' | b')'))
        && bytes.get(digits + 1).is_some_and(u8::is_ascii_whitespace)
}

fn heading_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    (1..=6).contains(&hashes)
        && trimmed
            .as_bytes()
            .get(hashes)
            .is_none_or(u8::is_ascii_whitespace)
}

fn block_boundary_line(line: &str) -> bool {
    heading_line(line) || list_marker_line(line)
}

/// Start of the final streaming inline block. Closed fenced code and earlier list/heading
/// blocks are excluded so their literal backticks and markers do not influence tail repair.
fn inline_tail_start(source: &str) -> usize {
    let mut start = 0usize;
    let mut offset = 0usize;
    let mut fence: Option<(u8, usize)> = None;
    for line in source.split_inclusive('\n') {
        let text = line.strip_suffix('\n').unwrap_or(line);
        let after = offset + line.len();
        if let Some((first, count)) = fence_marker(text) {
            match fence {
                None => fence = Some((first, count)),
                Some((ch, opening)) if ch == first && count >= opening => {
                    fence = None;
                    start = after;
                }
                _ => {}
            }
        } else if fence.is_none() {
            if text.trim().is_empty() {
                start = after;
            } else if block_boundary_line(text) {
                start = offset;
            }
        }
        offset = after;
    }
    start
}

pub(crate) fn stabilize_streaming_source(source: &str) -> String {
    if inside_unclosed_fence(source) {
        return source.to_owned();
    }
    let table_end = held_table_start(source).unwrap_or(source.len());
    let truncated = &source[..table_end];
    if truncated.is_empty() {
        return truncated.to_owned();
    }
    let start = inline_tail_start(truncated);
    if start >= truncated.len() {
        return truncated.to_owned();
    }
    let line = line_start(truncated, truncated.len());
    let scope = if piped(&truncated[line..]) {
        TailScope::Cell
    } else {
        TailScope::Para
    };
    let run = &truncated[start..];
    let Some(patch) = close_tail(run, scope) else {
        return truncated.to_owned();
    };
    let kept = run[..patch.cut].trim_end();
    let mut out = String::with_capacity(start + kept.len() + patch.closers.len());
    out.push_str(&truncated[..start]);
    out.push_str(kept);
    out.push_str(&patch.closers);
    out
}

// --- Terminal layout ---

type OutLine = Vec<OutSpan>;

#[derive(Clone, Debug)]
struct OutSpan {
    text: String,
    style: SpanStyle,
}

fn display_width(text: &str) -> usize {
    UnicodeWidthStr::width(text)
}

fn line_width(line: &[OutSpan]) -> usize {
    line.iter().map(|span| display_width(&span.text)).sum()
}

fn append_span(line: &mut OutLine, text: impl Into<String>, style: SpanStyle) {
    let text = text.into();
    if text.is_empty() {
        return;
    }
    if let Some(last) = line.last_mut()
        && last.style == style
    {
        last.text.push_str(&text);
        return;
    }
    line.push(OutSpan { text, style });
}

fn append_line(line: &mut OutLine, spans: &[OutSpan]) {
    for span in spans {
        append_span(line, span.text.clone(), span.style);
    }
}

fn blank_line(line: &OutLine) -> bool {
    line.iter().all(|span| span.text.trim().is_empty())
}

fn trim_line_end(line: &mut OutLine) {
    while let Some(last) = line.last_mut() {
        let trimmed = last.text.trim_end();
        if trimmed.len() == last.text.len() {
            break;
        }
        if trimmed.is_empty() {
            line.pop();
        } else {
            last.text.truncate(trimmed.len());
            break;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WrapTokenKind {
    Word,
    Space,
    Newline,
}

#[derive(Clone, Debug)]
struct WrapToken {
    text: String,
    style: SpanStyle,
    kind: WrapTokenKind,
}

fn push_wrap_token(
    tokens: &mut Vec<WrapToken>,
    text: String,
    style: SpanStyle,
    kind: WrapTokenKind,
) {
    if text.is_empty() {
        return;
    }
    if kind != WrapTokenKind::Newline
        && let Some(last) = tokens.last_mut()
        && last.kind == kind
        && last.style == style
    {
        last.text.push_str(&text);
        return;
    }
    tokens.push(WrapToken { text, style, kind });
}

fn wrap_tokens(pieces: &[Piece]) -> Vec<WrapToken> {
    let mut tokens = Vec::new();
    for piece in pieces {
        if piece.text.is_empty() {
            continue;
        }
        if piece.style.role == Role::Code && !piece.text.contains('\n') {
            push_wrap_token(
                &mut tokens,
                piece.text.clone(),
                piece.style,
                WrapTokenKind::Word,
            );
            continue;
        }
        let mut word = String::new();
        let mut spaces = String::new();
        for cluster in piece.text.graphemes(true) {
            if cluster.contains('\n') {
                push_wrap_token(
                    &mut tokens,
                    std::mem::take(&mut word),
                    piece.style,
                    WrapTokenKind::Word,
                );
                push_wrap_token(
                    &mut tokens,
                    std::mem::take(&mut spaces),
                    piece.style,
                    WrapTokenKind::Space,
                );
                push_wrap_token(
                    &mut tokens,
                    "\n".to_owned(),
                    piece.style,
                    WrapTokenKind::Newline,
                );
            } else if cluster.chars().all(char::is_whitespace) {
                push_wrap_token(
                    &mut tokens,
                    std::mem::take(&mut word),
                    piece.style,
                    WrapTokenKind::Word,
                );
                spaces.push_str(cluster);
            } else {
                push_wrap_token(
                    &mut tokens,
                    std::mem::take(&mut spaces),
                    piece.style,
                    WrapTokenKind::Space,
                );
                word.push_str(cluster);
            }
        }
        push_wrap_token(&mut tokens, word, piece.style, WrapTokenKind::Word);
        push_wrap_token(&mut tokens, spaces, piece.style, WrapTokenKind::Space);
    }
    tokens
}

fn prefixed_line(prefix: &[OutSpan]) -> (OutLine, usize) {
    let mut line = Vec::new();
    append_line(&mut line, prefix);
    let used = line_width(&line);
    (line, used)
}

fn wrap_pieces(
    pieces: &[Piece],
    columns: usize,
    first_prefix: &[OutSpan],
    continuation_prefix: &[OutSpan],
) -> Vec<OutLine> {
    let columns = columns.max(1);
    let tokens = wrap_tokens(pieces);
    if tokens.is_empty() {
        return vec![Vec::new()];
    }

    let mut lines = Vec::new();
    let (mut line, mut used) = prefixed_line(first_prefix);
    let mut prefix_width = line_width(first_prefix);

    macro_rules! flush {
        () => {{
            trim_line_end(&mut line);
            lines.push(std::mem::take(&mut line));
            let started = prefixed_line(continuation_prefix);
            line = started.0;
            used = started.1;
            prefix_width = line_width(continuation_prefix);
        }};
    }

    for token in tokens {
        match token.kind {
            WrapTokenKind::Newline => flush!(),
            WrapTokenKind::Space => {
                let width = display_width(&token.text);
                if used <= prefix_width {
                    continue;
                }
                if used + width <= columns {
                    append_span(&mut line, token.text, token.style);
                    used += width;
                } else {
                    flush!();
                }
            }
            WrapTokenKind::Word => {
                let word_width = display_width(&token.text);
                if used + word_width > columns && used > prefix_width {
                    flush!();
                }
                for cluster in token.text.graphemes(true) {
                    let cluster_width = display_width(cluster);
                    if cluster_width > 0 && used + cluster_width > columns && used > prefix_width {
                        flush!();
                    }
                    append_span(&mut line, cluster, token.style);
                    used += cluster_width;
                }
            }
        }
    }
    trim_line_end(&mut line);
    lines.push(line);
    lines
}

fn hard_wrap_spans(spans: &[OutSpan], columns: usize) -> Vec<OutLine> {
    let columns = columns.max(1);
    if spans.is_empty() {
        return vec![Vec::new()];
    }
    let mut rows = Vec::new();
    let mut line = Vec::new();
    let mut used = 0usize;
    for span in spans {
        for cluster in span.text.graphemes(true) {
            let width = display_width(cluster);
            if width > 0 && used + width > columns && used > 0 {
                rows.push(std::mem::take(&mut line));
                used = 0;
            }
            append_span(&mut line, cluster, span.style);
            used += width;
        }
    }
    if !line.is_empty() || rows.is_empty() {
        rows.push(line);
    }
    rows
}

fn contextualize(pieces: &[Piece], role: Role, bold: bool) -> Vec<Piece> {
    pieces
        .iter()
        .map(|piece| {
            let mut style = piece.style;
            if style.role == Role::Default {
                style.role = role;
            }
            if bold {
                style.bold = true;
            }
            Piece {
                text: piece.text.clone(),
                style,
            }
        })
        .collect()
}

fn push_block_gap(out: &mut Vec<OutLine>) {
    if out.last().is_some_and(|line| !blank_line(line)) {
        out.push(Vec::new());
    }
}

fn render_blocks(blocks: &[Block], columns: usize, out: &mut Vec<OutLine>, spaced: bool) {
    for (index, block) in blocks.iter().enumerate() {
        if spaced && index > 0 {
            push_block_gap(out);
        }
        render_block(block, columns, out);
    }
}

fn render_block(block: &Block, columns: usize, out: &mut Vec<OutLine>) {
    match block {
        Block::Paragraph(pieces) => {
            out.extend(wrap_pieces(pieces, columns, &[], &[]));
        }
        Block::Heading(pieces) => {
            let pieces = contextualize(pieces, Role::Heading, true);
            out.extend(wrap_pieces(&pieces, columns, &[], &[]));
        }
        Block::Code { code, lang } => render_code(code, lang.as_deref(), columns, out),
        Block::Rule => {
            let mut style = SpanStyle::role(Role::TableBorder);
            style.dim = true;
            out.push(vec![OutSpan {
                text: "─".repeat(columns.max(1)),
                style,
            }]);
        }
        Block::Quote(blocks) => {
            let mut inner = Vec::new();
            render_blocks(blocks, columns.saturating_sub(2).max(1), &mut inner, true);
            if inner.is_empty() {
                inner.push(Vec::new());
            }
            let mut prefix_style = SpanStyle::role(Role::Quote);
            prefix_style.dim = true;
            for line in inner {
                let mut quoted = vec![OutSpan {
                    text: "│ ".to_owned(),
                    style: prefix_style,
                }];
                append_line(&mut quoted, &line);
                out.push(quoted);
            }
        }
        Block::List {
            ordered,
            start,
            items,
        } => render_list(*ordered, *start, items, columns, out),
        Block::Table {
            alignments,
            header,
            rows,
        } => render_table(alignments, header, rows, columns, out),
        Block::FootnoteDefinition { label, blocks } => render_footnote(label, blocks, columns, out),
    }
}

fn render_list(
    ordered: bool,
    start: u64,
    items: &[Vec<Block>],
    columns: usize,
    out: &mut Vec<OutLine>,
) {
    for (index, item) in items.iter().enumerate() {
        let marker = if ordered {
            format!("{}. ", start.saturating_add(index as u64))
        } else {
            "• ".to_owned()
        };
        let marker_width = display_width(&marker);
        let child_columns = columns.saturating_sub(marker_width).max(1);
        let mut child = Vec::new();
        render_blocks(item, child_columns, &mut child, false);
        if child.is_empty() {
            child.push(Vec::new());
        }
        for (line_index, line) in child.into_iter().enumerate() {
            let mut row = Vec::new();
            if line_index == 0 {
                append_span(&mut row, marker.clone(), SpanStyle::role(Role::Accent));
            } else {
                append_span(&mut row, " ".repeat(marker_width), SpanStyle::PLAIN);
            }
            append_line(&mut row, &line);
            out.push(row);
        }
    }
}

fn render_footnote(label: &str, blocks: &[Block], columns: usize, out: &mut Vec<OutLine>) {
    let marker = format!("[^{label}]: ");
    let marker_width = display_width(&marker);
    let child_columns = columns.saturating_sub(marker_width).max(1);
    let mut child = Vec::new();
    render_blocks(blocks, child_columns, &mut child, true);
    if child.is_empty() {
        child.push(Vec::new());
    }
    for (index, line) in child.into_iter().enumerate() {
        let mut row = Vec::new();
        if index == 0 {
            append_span(&mut row, marker.clone(), SpanStyle::role(Role::Muted));
        } else {
            append_span(&mut row, " ".repeat(marker_width), SpanStyle::PLAIN);
        }
        append_line(&mut row, &line);
        out.push(row);
    }
}

fn span_style_from_highlight(style: Option<TokenStyle>) -> SpanStyle {
    let Some(style) = style else {
        return SpanStyle::role(Role::Code);
    };
    SpanStyle {
        fg: style.fg,
        role: Role::Code,
        bold: style.bold,
        italic: style.italic,
        underline: style.underline,
        strikethrough: false,
        dim: false,
    }
}

fn render_code(code: &str, lang: Option<&str>, columns: usize, out: &mut Vec<OutLine>) {
    let body_columns = columns.saturating_sub(2).max(1);
    let trimmed = code.strip_suffix('\n').unwrap_or(code);
    let highlighted = lang.and_then(|lang| highlight_lines(trimmed, lang));
    let rows: Vec<Vec<OutSpan>> = if let Some(lines) = highlighted {
        lines
            .iter()
            .map(|line| {
                line.iter()
                    .map(|piece: &HighlightPiece<'_>| OutSpan {
                        text: piece.text.to_owned(),
                        style: span_style_from_highlight(piece.style),
                    })
                    .collect()
            })
            .collect()
    } else {
        trimmed
            .split('\n')
            .map(|line| {
                if line.is_empty() {
                    Vec::new()
                } else {
                    vec![OutSpan {
                        text: line.to_owned(),
                        style: SpanStyle::role(Role::Code),
                    }]
                }
            })
            .collect()
    };

    if rows.is_empty() {
        out.push(vec![OutSpan {
            text: "  ".to_owned(),
            style: SpanStyle::role(Role::Code),
        }]);
        return;
    }
    for row in rows {
        for wrapped in hard_wrap_spans(&row, body_columns) {
            let mut line = vec![OutSpan {
                text: "  ".to_owned(),
                style: SpanStyle::role(Role::Code),
            }];
            append_line(&mut line, &wrapped);
            out.push(line);
        }
    }
}

fn inline_width(pieces: &[Piece]) -> usize {
    let mut width = 0usize;
    let mut current = 0usize;
    for piece in pieces {
        for cluster in piece.text.graphemes(true) {
            if cluster.contains('\n') {
                width = width.max(current);
                current = 0;
            } else {
                current += display_width(cluster);
            }
        }
    }
    width.max(current)
}

fn table_border_line(
    left: &str,
    junction: &str,
    right: &str,
    widths: &[usize],
    padding: usize,
) -> OutLine {
    let mut text = String::from(left);
    for (index, width) in widths.iter().enumerate() {
        if index > 0 {
            text.push_str(junction);
        }
        text.push_str(&"─".repeat(width + padding * 2));
    }
    text.push_str(right);
    let mut style = SpanStyle::role(Role::TableBorder);
    style.dim = true;
    vec![OutSpan { text, style }]
}

fn padded_cell_line(line: &OutLine, width: usize, alignment: Alignment) -> OutLine {
    let content_width = line_width(line);
    let missing = width.saturating_sub(content_width);
    let (left, right) = match alignment {
        Alignment::Right => (missing, 0),
        Alignment::Center => {
            let left = missing / 2;
            (left, missing - left)
        }
        Alignment::None | Alignment::Left => (0, missing),
    };
    let mut out = Vec::new();
    if left > 0 {
        append_span(&mut out, " ".repeat(left), SpanStyle::PLAIN);
    }
    append_line(&mut out, line);
    if right > 0 {
        append_span(&mut out, " ".repeat(right), SpanStyle::PLAIN);
    }
    out
}

fn render_table_row(
    cells: &[Vec<Piece>],
    columns_count: usize,
    widths: &[usize],
    alignments: &[Alignment],
    padding: usize,
    header: bool,
    out: &mut Vec<OutLine>,
) {
    let mut border_style = SpanStyle::role(Role::TableBorder);
    border_style.dim = true;
    let empty = Vec::new();
    let mut wrapped = Vec::new();
    for index in 0..columns_count {
        let pieces = cells.get(index).unwrap_or(&empty);
        let pieces = if header {
            contextualize(pieces, Role::Default, true)
        } else {
            pieces.clone()
        };
        wrapped.push(wrap_pieces(&pieces, widths[index].max(1), &[], &[]));
    }
    let height = wrapped.iter().map(Vec::len).max().unwrap_or(1);
    for row_index in 0..height {
        let mut line = Vec::new();
        append_span(&mut line, "│", border_style);
        for column in 0..columns_count {
            if padding > 0 {
                append_span(&mut line, " ".repeat(padding), SpanStyle::PLAIN);
            }
            let cell_lines = &wrapped[column];
            let empty_line = Vec::new();
            let cell_line = cell_lines.get(row_index).unwrap_or(&empty_line);
            let alignment = alignments.get(column).copied().unwrap_or(Alignment::None);
            append_line(
                &mut line,
                &padded_cell_line(cell_line, widths[column], alignment),
            );
            if padding > 0 {
                append_span(&mut line, " ".repeat(padding), SpanStyle::PLAIN);
            }
            append_span(&mut line, "│", border_style);
        }
        out.push(line);
    }
}

fn render_table(
    alignments: &[Alignment],
    header: &[Vec<Piece>],
    rows: &[Vec<Vec<Piece>>],
    columns: usize,
    out: &mut Vec<OutLine>,
) {
    let columns_count = alignments
        .len()
        .max(header.len())
        .max(rows.iter().map(Vec::len).max().unwrap_or(0));
    if columns_count == 0 || columns < columns_count + 1 {
        return;
    }
    let padding = if columns >= columns_count * 4 + 1 {
        1
    } else {
        0
    };
    let available = columns.saturating_sub(columns_count + 1 + columns_count * padding * 2);
    if available < columns_count {
        return;
    }

    let mut widths = vec![1usize; columns_count];
    for column in 0..columns_count {
        let mut natural = inline_width(header.get(column).map_or(&[], Vec::as_slice));
        for row in rows {
            natural = natural.max(inline_width(row.get(column).map_or(&[], Vec::as_slice)));
        }
        widths[column] = natural.max(1);
    }
    while widths.iter().sum::<usize>() > available {
        let Some((index, _)) = widths
            .iter()
            .enumerate()
            .filter(|(_, width)| **width > 1)
            .max_by_key(|(_, width)| *width)
        else {
            break;
        };
        widths[index] -= 1;
    }

    out.push(table_border_line("┌", "┬", "┐", &widths, padding));
    render_table_row(
        header,
        columns_count,
        &widths,
        alignments,
        padding,
        true,
        out,
    );
    out.push(table_border_line("├", "┼", "┤", &widths, padding));
    for row in rows {
        render_table_row(row, columns_count, &widths, alignments, padding, false, out);
    }
    out.push(table_border_line("└", "┴", "┘", &widths, padding));
}

fn render_document(blocks: &[Block], columns: usize) -> Vec<OutLine> {
    let mut lines = Vec::new();
    render_blocks(blocks, columns.max(1), &mut lines, true);
    let first = lines
        .iter()
        .position(|line| !blank_line(line))
        .unwrap_or(lines.len());
    if first == lines.len() {
        return Vec::new();
    }
    let mut end = lines.len();
    while end > first && blank_line(&lines[end - 1]) {
        end -= 1;
    }
    lines[first..end].to_vec()
}

fn push_render_span_json(out: &mut String, span: &OutSpan) {
    out.push_str("{\"text\":");
    push_json_string(out, &span.text);
    if let Some(fg) = span.style.fg {
        out.push_str(",\"fg\":");
        push_json_string(out, fg);
    }
    if span.style.role != Role::Default {
        out.push_str(",\"role\":");
        push_json_string(out, span.style.role.as_str());
    }
    if span.style.bold {
        out.push_str(",\"bold\":true");
    }
    if span.style.italic {
        out.push_str(",\"italic\":true");
    }
    if span.style.underline {
        out.push_str(",\"underline\":true");
    }
    if span.style.strikethrough {
        out.push_str(",\"strikethrough\":true");
    }
    if span.style.dim {
        out.push_str(",\"dim\":true");
    }
    out.push('}');
}

fn serialize_rendered_lines(lines: &[OutLine]) -> String {
    let span_count: usize = lines.iter().map(Vec::len).sum();
    let text_len: usize = lines.iter().flatten().map(|span| span.text.len()).sum();
    let mut out = String::with_capacity(text_len + span_count * 72 + lines.len() * 4 + 2);
    out.push('[');
    for (line_index, line) in lines.iter().enumerate() {
        if line_index > 0 {
            out.push(',');
        }
        out.push('[');
        for (span_index, span) in line.iter().enumerate() {
            if span_index > 0 {
                out.push(',');
            }
            push_render_span_json(&mut out, span);
        }
        out.push(']');
    }
    out.push(']');
    out
}

pub(crate) fn render_markdown_json(source: &str, columns: usize, streaming: bool) -> String {
    let normalized = crate::normalize_line_endings(source);
    let stabilized = if streaming {
        stabilize_streaming_source(&normalized)
    } else {
        normalized
    };
    let blocks = parse_document(&stabilized);
    let lines = render_document(&blocks, columns.max(1));
    serialize_rendered_lines(&lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn render(source: &str, columns: usize) -> Value {
        serde_json::from_str(&render_markdown_json(source, columns, false))
            .expect("valid render JSON")
    }

    fn render_streaming(source: &str, columns: usize) -> Value {
        serde_json::from_str(&render_markdown_json(source, columns, true))
            .expect("valid streaming render JSON")
    }

    fn text(document: &Value) -> String {
        document
            .as_array()
            .unwrap()
            .iter()
            .map(|line| {
                line.as_array()
                    .unwrap()
                    .iter()
                    .map(|span| span["text"].as_str().unwrap())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn lines(document: &Value) -> Vec<String> {
        document
            .as_array()
            .unwrap()
            .iter()
            .map(|line| {
                line.as_array()
                    .unwrap()
                    .iter()
                    .map(|span| span["text"].as_str().unwrap())
                    .collect()
            })
            .collect()
    }

    fn spans_with(document: &Value, key: &str) -> Vec<Value> {
        document
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|line| line.as_array().unwrap().iter())
            .filter(|span| span.get(key).is_some())
            .cloned()
            .collect()
    }

    #[test]
    fn renders_headings_inline_styles_links_and_rules() {
        let value = render(
            "# Title\n\nHello **bold** *italic* ~~strike~~ `code` [link](https://example.com).\n\n---",
            80,
        );
        let rendered = text(&value);
        assert!(rendered.contains("Title"));
        assert!(rendered.contains("Hello bold italic strike code link."));
        assert!(rendered.contains("───"));
        assert!(!rendered.contains("**"));
        assert!(!rendered.contains("~~"));
        let roles: Vec<_> = spans_with(&value, "role");
        assert!(roles.iter().any(|span| span["role"] == "heading"));
        assert!(
            roles
                .iter()
                .any(|span| span["role"] == "link" && span["underline"] == true)
        );
        assert!(roles.iter().any(|span| span["role"] == "code"));
        assert!(
            spans_with(&value, "bold")
                .iter()
                .any(|span| span["text"] == "bold")
        );
        assert!(
            spans_with(&value, "italic")
                .iter()
                .any(|span| span["text"] == "italic")
        );
        assert!(
            spans_with(&value, "strikethrough")
                .iter()
                .any(|span| span["text"] == "strike")
        );
    }

    #[test]
    fn renders_gfm_table_with_unicode_box_drawing() {
        let value = render(
            "| Name | Value |\n| :--- | ----: |\n| abc | 12 |\n|  | 34 |",
            40,
        );
        let rendered = text(&value);
        assert!(rendered.contains("┌"));
        assert!(rendered.contains("┬"));
        assert!(rendered.contains("│ Name"));
        assert!(rendered.contains("├"));
        assert!(rendered.contains("└"));
        assert!(rendered.contains(""));
        for line in lines(&value) {
            assert!(display_width(&line) <= 40, "table line fits: {line:?}");
        }
    }

    #[test]
    fn renders_task_lists_nested_lists_quotes_and_autolinks() {
        let value = render(
            "- [x] done\n- [ ] pending\n  - nested **bold**\n1. first\n2. second\n\n> quote\n\nVisit https://example.com/test.",
            72,
        );
        let rendered = text(&value);
        assert!(rendered.contains("☑ done"));
        assert!(rendered.contains("☐ pending"));
        assert!(rendered.contains("nested bold"));
        assert!(rendered.contains("1. first"));
        assert!(rendered.contains("2. second"));
        assert!(rendered.contains("│ quote"));
        assert!(rendered.contains("https://example.com/test"));
        assert!(spans_with(&value, "role").iter().any(|span| {
            span["role"] == "link"
                && span["text"]
                    .as_str()
                    .is_some_and(|text| text.starts_with("https://"))
        }));
    }

    #[test]
    fn wraps_cjk_and_narrow_text_by_display_width() {
        let source = "\u{4f60}\u{597d}\u{4e16}\u{754c}\u{ff0c}\u{8fd9}\u{662f}\u{4e00}\u{6bb5}\u{5f88}\u{957f}\u{7684}\u{4e2d}\u{6587}\u{6587}\u{672c}";
        let value = render(source, 6);
        let rows = lines(&value);
        assert!(rows.len() >= 2);
        assert_eq!(rows.join(""), source);
        for line in rows {
            assert!(display_width(&line) <= 6, "CJK line fits: {line:?}");
        }

        let emoji = render("emoji 👨‍👩‍👧‍👧 end", 8);
        for line in lines(&emoji) {
            assert!(display_width(&line) <= 8, "emoji line fits: {line:?}");
        }
        assert!(text(&emoji).contains("👨‍👩‍👧‍👧"), "emoji grapheme is not split");
    }

    #[test]
    fn highlights_fenced_typescript_and_rust_code() {
        let value = render(
            "```ts\nconst x: number = 1;\n```\n\n```rust\nfn main() {}\n```",
            60,
        );
        let rendered = text(&value);
        assert!(rendered.contains("const x: number = 1;"));
        assert!(rendered.contains("fn main() {}"));
        let colored: Vec<_> = spans_with(&value, "fg");
        assert!(colored.len() >= 2, "code tokens carry colors: {colored:?}");
        assert!(
            colored
                .iter()
                .all(|span| span["fg"].as_str().is_some_and(|fg| fg.starts_with('#')))
        );
    }

    #[test]
    fn fenced_info_strings_accept_common_brace_and_dot_language_forms() {
        for info in ["ts", ".ts", "{.ts}"] {
            let value = render(&format!("```{info}\nconst x: number = 1;\n```"), 60);
            assert!(
                !spans_with(&value, "fg").is_empty(),
                "{info} should highlight"
            );
        }
    }

    #[test]
    fn unsupported_fenced_language_renders_plain_code() {
        let value = render("```not-a-real-language\nplain <code>\n```", 60);
        assert!(text(&value).contains("plain <code>"));
        assert!(spans_with(&value, "fg").is_empty());
    }

    #[test]
    fn streaming_closes_unclosed_inline_markup() {
        for (source, needle, key) in [
            ("hello **wor", "wor", "bold"),
            ("hello *ita", "ita", "italic"),
            ("hello ~~str", "str", "strikethrough"),
        ] {
            let value = render_streaming(source, 60);
            assert!(!text(&value).contains("**"));
            assert!(
                spans_with(&value, key)
                    .iter()
                    .any(|span| span["text"].as_str().unwrap().contains(needle)),
                "{source}"
            );
        }
        let code = render_streaming("hello `cod", 60);
        assert!(!text(&code).contains('`'));
        assert!(
            spans_with(&code, "role")
                .iter()
                .any(|span| span["role"] == "code" && span["text"] == "cod")
        );
    }

    #[test]
    fn streaming_hides_incomplete_link_markers_but_shows_label() {
        let label_only = render_streaming("see [link text", 60);
        assert!(text(&label_only).contains("link text"));
        assert!(!text(&label_only).contains('['));
        let destination = render_streaming("see [link](https://ex", 60);
        assert!(text(&destination).contains("link"));
        assert!(!text(&destination).contains('['));
        assert!(!text(&destination).contains("https://ex"));
    }

    #[test]
    fn streaming_holds_partial_pipe_table_tail() {
        let partial = render_streaming("| Name | Value\n", 60);
        assert_eq!(text(&partial), "");
        let delimiter_open = render_streaming("| Name | Value |\n| --- | ---", 60);
        assert_eq!(text(&delimiter_open), "");
        let valid = render_streaming("| Name | Value |\n| --- | --- |\n", 60);
        assert!(text(&valid).contains("┌"));
    }

    #[test]
    fn streaming_tail_repair_ignores_backticks_inside_closed_fences() {
        let value = render_streaming("```text\n`literal`\n```\nhello **wor", 60);
        let rendered = text(&value);
        assert!(rendered.contains("`literal`"));
        assert!(rendered.contains("hello wor"));
        assert!(
            spans_with(&value, "bold")
                .iter()
                .any(|span| span["text"] == "wor")
        );
    }

    #[test]
    fn streaming_hides_ambiguous_trailing_markers_and_keeps_pipe_inside_fence() {
        let marker = render_streaming("and **", 40);
        assert_eq!(text(&marker), "and");
        let pipe_code = render_streaming(
            "```text
| not | a table
",
            40,
        );
        assert!(text(&pipe_code).contains("| not | a table"));
    }

    #[test]
    fn streaming_unclosed_fence_still_highlights_received_code() {
        let value = render_streaming("```ts\nconst x: number = 1;\n", 60);
        assert!(text(&value).contains("const x: number = 1;"));
        assert!(!spans_with(&value, "fg").is_empty());
    }

    #[test]
    fn autolinks_trim_punctuation_and_support_www_and_cjk_boundaries() {
        let value = render(
            "See https://example.com/a(b). Then www.example.com/x，done",
            100,
        );
        let links: Vec<_> = spans_with(&value, "role")
            .into_iter()
            .filter(|span| span["role"] == "link")
            .collect();
        assert!(
            links
                .iter()
                .any(|span| span["text"] == "https://example.com/a(b)"),
            "{links:?}"
        );
        assert!(
            links.iter().any(|span| span["text"] == "www.example.com/x"),
            "{links:?}"
        );
        assert!(!links.iter().any(|span| {
            span["text"]
                .as_str()
                .is_some_and(|text| text.ends_with('.') || text.ends_with('，'))
        }));
    }

    #[test]
    fn footnotes_render_references_and_definitions() {
        let value = render("A note[^n].\n\n[^n]: footnote text", 60);
        let rendered = text(&value);
        assert!(rendered.contains("[^n]"));
        assert!(rendered.contains("footnote text"));
    }
}
