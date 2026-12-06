//! Structured Markdown AST serialization for T3 Code terminal rendering.

use pulldown_cmark::{Alignment, BlockQuoteKind, CodeBlockKind, Event, HeadingLevel, Tag, TagEnd};

use crate::markdown::{
    is_loose_inline, parser_options, scan_bare_urls, stabilize_streaming_source,
};
use crate::{HighlightPiece, highlight_lines, normalize_line_endings, push_json_string};
use pulldown_cmark::Parser;
use std::iter::Peekable;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct AstSpan {
    text: String,
    bold: bool,
    italic: bool,
    strike: bool,
    code: bool,
    href: Option<String>,
    title: Option<String>,
    image_src: Option<String>,
    image_alt: Option<String>,
    footnote_ref: Option<String>,
}

impl AstSpan {
    fn same_style(&self, other: &AstSpan) -> bool {
        self.bold == other.bold
            && self.italic == other.italic
            && self.strike == other.strike
            && self.code == other.code
            && self.href == other.href
            && self.title == other.title
            && self.image_src == other.image_src
            && self.image_alt == other.image_alt
            && self.footnote_ref == other.footnote_ref
    }
}

#[derive(Clone, Debug, Default)]
struct InlineState {
    bold: bool,
    italic: bool,
    strike: bool,
    code: bool,
    href: Option<String>,
    title: Option<String>,
}

impl InlineState {
    fn span(&self, text: impl Into<String>) -> AstSpan {
        AstSpan {
            text: text.into(),
            bold: self.bold,
            italic: self.italic,
            strike: self.strike,
            code: self.code,
            href: self.href.clone(),
            title: self.title.clone(),
            image_src: None,
            image_alt: None,
            footnote_ref: None,
        }
    }
}

#[derive(Clone, Debug)]
struct AstListItem {
    checked: Option<bool>,
    blocks: Vec<AstBlock>,
}

#[derive(Clone, Debug)]
enum AstBlock {
    Heading {
        level: u8,
        spans: Vec<AstSpan>,
    },
    Paragraph {
        spans: Vec<AstSpan>,
    },
    CodeBlock {
        lang: Option<String>,
        title: Option<String>,
        closed: bool,
        raw_code: String,
    },
    Blockquote {
        alert: Option<&'static str>,
        blocks: Vec<AstBlock>,
    },
    List {
        ordered: bool,
        start: u64,
        items: Vec<AstListItem>,
    },
    Table {
        alignments: Vec<Alignment>,
        header: Vec<Vec<AstSpan>>,
        rows: Vec<Vec<Vec<AstSpan>>>,
    },
    Rule,
    Footnote {
        label: String,
        blocks: Vec<AstBlock>,
    },
    Details {
        summary: Vec<AstSpan>,
        open: bool,
        blocks: Vec<AstBlock>,
    },
}

struct ParseState {
    fence_closed: Vec<bool>,
    fence_index: usize,
    details_depth: usize,
    pending_html: Vec<String>,
}

impl ParseState {
    fn new(source: &str, details_depth: usize) -> Self {
        Self {
            fence_closed: fence_closed_states(source),
            fence_index: 0,
            details_depth,
            pending_html: Vec::new(),
        }
    }

    fn next_fence_closed(&mut self) -> bool {
        let closed = self.fence_closed.get(self.fence_index).copied().unwrap_or(true);
        self.fence_index += 1;
        closed
    }
}

fn ast_fence_marker(line: &str) -> Option<(u8, usize)> {
    let trimmed = line.trim_start_matches([' ', '\t', '>']);
    let first = trimmed.as_bytes().first().copied()?;
    if first != b'`' && first != b'~' { return None; }
    let count = trimmed.bytes().take_while(|&byte| byte == first).count();
    (count >= 3).then_some((first, count))
}

fn fence_closing_line(marker: Option<(u8, usize)>, line: &str, opening: (u8, usize)) -> bool {
    let Some((first, count)) = marker else { return false; };
    let trimmed = line.trim_start_matches([' ', '\t', '>']);
    first == opening.0
        && count >= opening.1
        && trimmed[count..].trim_matches([' ', '\t']).is_empty()
}

/// Whether a fenced block's own source range ends in a valid closing fence.
fn fenced_block_closed(block_source: &str) -> bool {
    let trimmed = block_source.trim_end_matches(['\n', '\r']);
    let mut lines = trimmed.lines();
    let Some(opening) = lines.next().and_then(ast_fence_marker) else { return true; };
    let Some(last) = lines.next_back() else { return false; };
    fence_closing_line(ast_fence_marker(last), last, opening)
}

/// Closedness of every fenced code block, in parser order, derived from
/// pulldown-cmark's own block ranges so indented code and HTML blocks that
/// merely contain backticks cannot be miscounted as fences.
fn fence_closed_states(source: &str) -> Vec<bool> {
    Parser::new_ext(source, parser_options())
        .into_offset_iter()
        .filter_map(|(event, range)| match event {
            Event::Start(Tag::CodeBlock(CodeBlockKind::Fenced(_))) => {
                Some(source.get(range).is_none_or(fenced_block_closed))
            }
            _ => None,
        })
        .collect()
}

type MarkdownEvents<'a> = Peekable<Parser<'a>>;

fn push_span(spans: &mut Vec<AstSpan>, span: AstSpan) {
    if span.text.is_empty() && span.image_src.is_none() {
        return;
    }
    if let Some(last) = spans.last_mut()
        && last.same_style(&span)
    {
        last.text.push_str(&span.text);
        return;
    }
    spans.push(span);
}

fn push_state_span(spans: &mut Vec<AstSpan>, text: impl Into<String>, state: &InlineState) {
    push_span(spans, state.span(text));
}

fn parse_inline_scope(
    events: &mut MarkdownEvents<'_>,
    end: &TagEnd,
    state: InlineState,
) -> Vec<AstSpan> {
    let mut spans = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::End(tag) if &tag == end => break,
            event => handle_inline_event(event, events, &state, &mut spans),
        }
    }
    finish_spans(spans)
}

fn flatten_alt_text(spans: &[AstSpan]) -> String {
    spans.iter().map(|span| span.text.as_str()).collect()
}

fn handle_inline_event(
    event: Event<'_>,
    events: &mut MarkdownEvents<'_>,
    state: &InlineState,
    spans: &mut Vec<AstSpan>,
) {
    match event {
        Event::Text(text) => push_state_span(spans, text.into_string(), state),
        Event::Code(code) => {
            let mut code_state = state.clone();
            code_state.code = true;
            push_state_span(spans, code.into_string(), &code_state);
        }
        Event::InlineMath(math) | Event::DisplayMath(math) => {
            let mut code_state = state.clone();
            code_state.code = true;
            push_state_span(spans, math.into_string(), &code_state);
        }
        Event::InlineHtml(_) | Event::Html(_) => {}
        Event::FootnoteReference(label) => {
            let label = label.into_string();
            let mut span = state.span(format!("[^{label}]"));
            span.footnote_ref = Some(label);
            push_span(spans, span);
        }
        Event::SoftBreak => push_state_span(spans, "\n", state),
        Event::HardBreak => push_state_span(spans, "\n", state),
        Event::TaskListMarker(_) => {}
        Event::Start(Tag::Strong) => {
            let mut nested_state = state.clone();
            nested_state.bold = true;
            spans.extend(parse_inline_scope(events, &TagEnd::Strong, nested_state));
        }
        Event::Start(Tag::Emphasis) => {
            let mut nested_state = state.clone();
            nested_state.italic = true;
            spans.extend(parse_inline_scope(events, &TagEnd::Emphasis, nested_state));
        }
        Event::Start(Tag::Strikethrough) => {
            let mut nested_state = state.clone();
            nested_state.strike = true;
            spans.extend(parse_inline_scope(
                events,
                &TagEnd::Strikethrough,
                nested_state,
            ));
        }
        Event::Start(Tag::Superscript) => {
            spans.extend(parse_inline_scope(
                events,
                &TagEnd::Superscript,
                state.clone(),
            ));
        }
        Event::Start(Tag::Subscript) => {
            spans.extend(parse_inline_scope(
                events,
                &TagEnd::Subscript,
                state.clone(),
            ));
        }
        Event::Start(Tag::Link {
            dest_url, title, ..
        }) => {
            let mut nested_state = state.clone();
            nested_state.href = Some(dest_url.into_string());
            let title = title.into_string();
            nested_state.title = (!title.is_empty()).then_some(title);
            spans.extend(parse_inline_scope(events, &TagEnd::Link, nested_state));
        }
        Event::Start(Tag::Image {
            dest_url, title, ..
        }) => {
            let mut alt_state = state.clone();
            alt_state.href = None;
            alt_state.title = None;
            let children = parse_inline_scope(events, &TagEnd::Image, alt_state);
            let alt = flatten_alt_text(&children);
            let mut image = state.span(alt.clone());
            let image_title = title.into_string();
            if !image_title.is_empty() {
                image.title = Some(image_title);
            }
            image.image_src = Some(dest_url.into_string());
            image.image_alt = Some(alt);
            push_span(spans, image);
        }
        _ => {}
    }
}

fn parse_tight_paragraph(first: Event<'_>, events: &mut MarkdownEvents<'_>) -> Vec<AstSpan> {
    let state = InlineState::default();
    let mut spans = Vec::new();
    handle_inline_event(first, events, &state, &mut spans);
    while matches!(events.peek(), Some(event) if is_loose_inline(event)) {
        let Some(event) = events.next() else { break };
        handle_inline_event(event, events, &state, &mut spans);
    }
    finish_spans(spans)
}

fn bare_url_href(text: &str) -> String {
    if text.starts_with("www.") {
        format!("http://{text}")
    } else {
        text.to_owned()
    }
}

fn autolink_span(span: &AstSpan) -> Vec<AstSpan> {
    if span.href.is_some()
        || span.code
        || span.image_src.is_some()
        || span.footnote_ref.is_some()
        || (!span.text.contains("://") && !span.text.contains("www."))
    {
        return vec![span.clone()];
    }
    let mut links = Vec::new();
    scan_bare_urls(&span.text, &mut links);
    if links.is_empty() {
        return vec![span.clone()];
    }
    let mut out = Vec::new();
    let mut cursor = 0usize;
    for (start, end) in links {
        if start > cursor {
            out.push(AstSpan {
                text: span.text[cursor..start].to_owned(),
                ..span.clone()
            });
        }
        let url = &span.text[start..end];
        out.push(AstSpan {
            text: url.to_owned(),
            href: Some(bare_url_href(url)),
            ..span.clone()
        });
        cursor = end;
    }
    if cursor < span.text.len() {
        out.push(AstSpan {
            text: span.text[cursor..].to_owned(),
            ..span.clone()
        });
    }
    out
}

fn finish_spans(spans: Vec<AstSpan>) -> Vec<AstSpan> {
    let mut merged: Vec<AstSpan> = Vec::new();
    for span in spans {
        push_span(&mut merged, span);
    }
    let mut out = Vec::new();
    for span in &merged {
        for piece in autolink_span(span) {
            push_span(&mut out, piece);
        }
    }
    out
}

fn fence_language_token(info: &str) -> &str {
    let mut first = info.trim().split_whitespace().next().unwrap_or("");
    if let Some(inner) = first.strip_prefix('{').and_then(|text| text.strip_suffix('}')) {
        first = inner;
    }
    first.strip_prefix('.').unwrap_or(first)
}

fn code_block_lang(kind: &CodeBlockKind<'_>) -> Option<String> {
    match kind {
        CodeBlockKind::Indented => None,
        CodeBlockKind::Fenced(info) => {
            let first = fence_language_token(info);
            (!first.is_empty()).then(|| first.to_owned())
        }
    }
}

fn info_tokens(info: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let bytes = info.as_bytes();
    let mut at = 0usize;
    while at < bytes.len() {
        while at < bytes.len() && bytes[at].is_ascii_whitespace() { at += 1; }
        if at >= bytes.len() { break; }
        let start = at;
        let mut quote = 0u8;
        while at < bytes.len() {
            let byte = bytes[at];
            if quote != 0 {
                if byte == quote { quote = 0; }
            } else if byte == b'"' || byte == b'\'' {
                quote = byte;
            } else if byte.is_ascii_whitespace() {
                break;
            }
            at += 1;
        }
        tokens.push(&info[start..at]);
    }
    tokens
}

fn unquote_info_value(value: &str) -> &str {
    if value.len() >= 2 {
        let bytes = value.as_bytes();
        if (bytes[0] == b'"' && bytes[value.len() - 1] == b'"')
            || (bytes[0] == b'\'' && bytes[value.len() - 1] == b'\'')
        {
            return &value[1..value.len() - 1];
        }
    }
    value
}

fn fence_title_token(token: &str) -> bool {
    let Some((name, extension)) = token.rsplit_once('.') else { return false; };
    !name.is_empty()
        && !extension.is_empty()
        && extension.bytes().all(|byte| byte.is_ascii_alphanumeric())
        && token.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'@' | b'.' | b'/' | b'-')
        })
}

fn code_block_title(info: &str) -> Option<String> {
    let tokens = info_tokens(info);
    for token in &tokens {
        for key in ["title", "filename", "file"] {
            let Some((name, value)) = token.split_once('=') else { continue; };
            if name.eq_ignore_ascii_case(key) {
                let value = unquote_info_value(value).trim();
                return (!value.is_empty()).then(|| value.to_owned());
            }
        }
    }
    let language = fence_language_token(info);
    tokens
        .iter()
        .skip_while(|token| **token == language)
        .find(|token| fence_title_token(token))
        .map(|token| (*token).to_owned())
}

fn parse_code_block(
    events: &mut MarkdownEvents<'_>,
    kind: CodeBlockKind<'_>,
    state: &mut ParseState,
) -> AstBlock {
    let (lang, title, closed) = match &kind {
        CodeBlockKind::Indented => (None, None, true),
        CodeBlockKind::Fenced(info) => (
            code_block_lang(&kind),
            code_block_title(info),
            state.next_fence_closed(),
        ),
    };
    let mut code = String::new();
    while let Some(event) = events.next() {
        match event {
            Event::Text(text) | Event::Html(text) => code.push_str(&text),
            Event::End(TagEnd::CodeBlock) => break,
            _ => {}
        }
    }
    let raw_code = code.strip_suffix('\n').unwrap_or(&code).to_owned();
    AstBlock::CodeBlock { lang, title, closed, raw_code }
}

fn parse_list_item(events: &mut MarkdownEvents<'_>, state: &mut ParseState) -> AstListItem {
    let mut checked = None;
    let mut blocks = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::End(TagEnd::Item) => break,
            Event::TaskListMarker(value) if checked.is_none() && blocks.is_empty() => {
                checked = Some(value);
            }
            event if is_loose_inline(&event) => {
                blocks.push(AstBlock::Paragraph {
                    spans: parse_tight_paragraph(event, events),
                });
            }
            Event::Start(tag) => {
                if matches!(tag, Tag::Paragraph)
                    && checked.is_none()
                    && blocks.is_empty()
                    && matches!(events.peek(), Some(Event::TaskListMarker(_)))
                {
                    if let Some(Event::TaskListMarker(value)) = events.next() {
                        checked = Some(value);
                    }
                }
                if let Some(block) = parse_block_from_start(tag, events, state) {
                    blocks.push(block);
                }
                drain_pending_html(events, state, &mut blocks);
            }
            _ => {}
        }
    }
    AstListItem { checked, blocks }
}

fn parse_list(events: &mut MarkdownEvents<'_>, start: Option<u64>, state: &mut ParseState) -> AstBlock {
    let mut items = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::Start(Tag::Item) => items.push(parse_list_item(events, state)),
            Event::End(TagEnd::List(_)) => break,
            _ => {}
        }
    }
    AstBlock::List {
        ordered: start.is_some(),
        start: start.unwrap_or(1),
        items,
    }
}

fn parse_table(events: &mut MarkdownEvents<'_>, alignments: Vec<Alignment>) -> AstBlock {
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
    AstBlock::Table {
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


fn find_ascii_ci(haystack: &str, needle: &str, from: usize) -> Option<usize> {
    let bytes = haystack.as_bytes();
    let needle = needle.as_bytes();
    if needle.is_empty() || from >= bytes.len() || bytes.len() - from < needle.len() {
        return None;
    }
    (from..=bytes.len() - needle.len()).find(|index| bytes[*index..*index + needle.len()].eq_ignore_ascii_case(needle))
}

fn tag_end(html: &str, start: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut quote = 0u8;
    let mut at = start;
    while at < bytes.len() {
        let byte = bytes[at];
        if quote != 0 {
            if byte == quote { quote = 0; }
        } else if byte == b'"' || byte == b'\'' {
            quote = byte;
        } else if byte == b'>' {
            return Some(at + 1);
        }
        at += 1;
    }
    None
}

fn is_details_open_delimiter(byte: u8) -> bool {
    byte == b'>' || byte == b'/' || byte.is_ascii_whitespace()
}

fn is_details_close_delimiter(byte: u8) -> bool {
    byte == b'>' || byte.is_ascii_whitespace()
}

fn find_details_open(html: &str, from: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut at = from;
    while let Some(pos) = find_ascii_ci(html, "<details", at) {
        if bytes.get(pos + 8).is_some_and(|byte| is_details_open_delimiter(*byte)) {
            return Some(pos);
        }
        at = pos + 8;
    }
    None
}

fn find_details_close(html: &str, from: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut at = from;
    while let Some(pos) = find_ascii_ci(html, "</details", at) {
        if bytes.get(pos + 9).is_some_and(|byte| is_details_close_delimiter(*byte)) {
            return Some(pos);
        }
        at = pos + 9;
    }
    None
}

fn matching_details_close(html: &str, from: usize) -> Option<(usize, usize)> {
    let mut depth = 1usize;
    let mut at = from;
    loop {
        let open = find_details_open(html, at);
        let close = find_details_close(html, at);
        let Some(close_start) = close else { return None; };
        if open.is_some_and(|open_start| open_start < close_start) {
            depth += 1;
            let open_start = open.unwrap();
            at = tag_end(html, open_start).unwrap_or(open_start + 8);
            continue;
        }
        depth -= 1;
        let close_end = tag_end(html, close_start)?;
        if depth == 0 { return Some((close_start, close_end)); }
        at = close_end;
    }
}

fn find_unmatched_details_close(html: &str) -> Option<(usize, usize)> {
    let mut depth = 0usize;
    let mut at = 0usize;
    loop {
        let open = find_details_open(html, at);
        let close = find_details_close(html, at);
        let Some(close_start) = close else { return None; };
        if open.is_some_and(|open_start| open_start < close_start) {
            depth += 1;
            let open_start = open.unwrap();
            at = tag_end(html, open_start).unwrap_or(open_start + 8);
            continue;
        }
        let close_end = tag_end(html, close_start)?;
        if depth == 0 {
            return Some((close_start, close_end));
        }
        depth -= 1;
        at = close_end;
    }
}

fn find_first_unmatched_details_open(html: &str) -> Option<usize> {
    let mut opens = Vec::new();
    let mut at = 0usize;
    loop {
        let open = find_details_open(html, at);
        let close = find_details_close(html, at);
        match (open, close) {
            (Some(open_start), Some(close_start)) if open_start < close_start => {
                opens.push(open_start);
                at = tag_end(html, open_start).unwrap_or(open_start + 8);
            }
            (_, Some(close_start)) => {
                opens.pop();
                at = tag_end(html, close_start).unwrap_or(close_start + 9);
            }
            (Some(open_start), None) => {
                opens.push(open_start);
                at = tag_end(html, open_start).unwrap_or(open_start + 8);
            }
            (None, None) => break,
        }
    }
    opens.first().copied()
}

fn decode_html_text(text: &str) -> String {
    text.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

fn strip_html_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0usize;
    while at < text.len() {
        if text.as_bytes()[at] == b'<' {
            if let Some(end) = tag_end(text, at) {
                at = end;
                continue;
            }
        }
        let ch = text[at..].chars().next().unwrap();
        out.push(ch);
        at += ch.len_utf8();
    }
    decode_html_text(&out).trim().to_owned()
}

fn parse_summary_spans(text: &str) -> Vec<AstSpan> {
    let plain = strip_html_tags(text);
    if plain.is_empty() {
        return vec![InlineState::default().span("Details")];
    }
    let parser = Parser::new_ext(&plain, parser_options());
    let mut events = parser.peekable();
    let mut spans = Vec::new();
    let state = InlineState::default();
    while let Some(event) = events.next() {
        match event {
            Event::Start(Tag::Paragraph) | Event::Start(Tag::Heading { .. }) => {}
            Event::End(TagEnd::Paragraph) | Event::End(TagEnd::Heading(_)) => break,
            event if is_loose_inline(&event) => handle_inline_event(event, &mut events, &state, &mut spans),
            _ => {}
        }
    }
    let spans = finish_spans(spans);
    if spans.is_empty() { vec![InlineState::default().span(plain)] } else { spans }
}

fn details_open(tag: &str) -> bool {
    let lower = tag.to_ascii_lowercase();
    lower[7..].split(|ch: char| ch.is_ascii_whitespace() || ch == '>')
        .any(|part| part == "open" || part.starts_with("open="))
}

fn summary_and_content(inner: &str) -> (Vec<AstSpan>, &str) {
    let Some(summary_open) = find_ascii_ci(inner, "<summary", 0) else {
        return (vec![InlineState::default().span("Details")], inner);
    };
    let Some(summary_open_end) = tag_end(inner, summary_open) else {
        return (vec![InlineState::default().span("Details")], inner);
    };
    let Some(summary_close) = find_ascii_ci(inner, "</summary", summary_open_end) else {
        return (vec![InlineState::default().span("Details")], inner);
    };
    let Some(summary_close_end) = tag_end(inner, summary_close) else {
        return (vec![InlineState::default().span("Details")], inner);
    };
    (
        parse_summary_spans(&inner[summary_open_end..summary_close]),
        &inner[summary_close_end..],
    )
}

fn details_block_from_parts(open: bool, summary: Vec<AstSpan>, content: &str, depth: usize) -> Option<AstBlock> {
    if depth > 16 { return None; }
    let trimmed = content.trim_matches('\n');
    Some(AstBlock::Details {
        summary,
        open,
        blocks: if trimmed.trim().is_empty() { Vec::new() } else { parse_document_depth(trimmed, depth + 1) },
    })
}

fn collect_html_block(events: &mut MarkdownEvents<'_>) -> String {
    let mut html = String::new();
    while let Some(event) = events.next() {
        match event {
            Event::Html(text) | Event::InlineHtml(text) => html.push_str(&text),
            Event::End(TagEnd::HtmlBlock) => break,
            _ => {}
        }
    }
    html
}

fn parse_pending_html_fragment(
    html: String,
    events: &mut MarkdownEvents<'_>,
    state: &mut ParseState,
    blocks: &mut Vec<AstBlock>,
) {
    if let Some(split_at) = find_first_unmatched_details_open(&html) {
        let before = html[..split_at].trim_matches('\n');
        if !before.trim().is_empty() {
            blocks.extend(parse_document_depth(before, state.details_depth));
        }
        let remainder = html[split_at..].to_owned();
        if let Some(block) = parse_details_html(remainder, events, state) {
            blocks.push(block);
        }
        return;
    }
    let trimmed = html.trim_matches('\n');
    if !trimmed.trim().is_empty() {
        blocks.extend(parse_document_depth(trimmed, state.details_depth));
    }
}

fn drain_pending_html(
    events: &mut MarkdownEvents<'_>,
    state: &mut ParseState,
    blocks: &mut Vec<AstBlock>,
) {
    while let Some(html) = state.pending_html.pop() {
        parse_pending_html_fragment(html, events, state, blocks);
    }
}

fn handle_details_tail_html(
    html: String,
    from_pending: bool,
    events: &mut MarkdownEvents<'_>,
    state: &mut ParseState,
    blocks: &mut Vec<AstBlock>,
) -> bool {
    if let Some((close_start, close_end)) = find_unmatched_details_close(&html) {
        let before = html[..close_start].trim_matches('\n');
        if !before.trim().is_empty() {
            blocks.extend(parse_document_depth(before, state.details_depth));
        }
        let after = html[close_end..].trim_matches('\n');
        if !after.trim().is_empty() {
            state.pending_html.push(after.to_owned());
        }
        return true;
    }
    if from_pending {
        parse_pending_html_fragment(html, events, state, blocks);
    } else if let Some(block) = parse_details_html(html, events, state) {
        blocks.push(block);
    }
    false
}

fn parse_details_tail(
    events: &mut MarkdownEvents<'_>,
    state: &mut ParseState,
    blocks: &mut Vec<AstBlock>,
) -> bool {
    loop {
        if let Some(html) = state.pending_html.pop() {
            if handle_details_tail_html(html, true, events, state, blocks) {
                return true;
            }
            continue;
        }
        if matches!(events.peek(), Some(Event::End(_))) {
            return false;
        }
        let Some(event) = events.next() else {
            return false;
        };
        match event {
            event if is_loose_inline(&event) => blocks.push(AstBlock::Paragraph {
                spans: parse_tight_paragraph(event, events),
            }),
            Event::Start(Tag::HtmlBlock) => {
                let html = collect_html_block(events);
                if handle_details_tail_html(html, false, events, state, blocks) {
                    return true;
                }
            }
            Event::Start(tag) => {
                if let Some(block) = parse_block_from_start(tag, events, state) {
                    blocks.push(block);
                }
            }
            Event::Rule => blocks.push(AstBlock::Rule),
            _ => {}
        }
    }
}

fn parse_details_html(
    html: String,
    events: &mut MarkdownEvents<'_>,
    state: &mut ParseState,
) -> Option<AstBlock> {
    let details_start = find_details_open(&html, 0)?;
    if !html[..details_start].trim().is_empty() || state.details_depth > 16 {
        return None;
    }
    let open_end = tag_end(&html, details_start)?;
    let open = details_open(&html[details_start..open_end]);
    if let Some((close_start, close_end)) = matching_details_close(&html, open_end) {
        let after = html[close_end..].trim_matches('\n');
        if !after.trim().is_empty() {
            state.pending_html.push(after.to_owned());
        }
        let inner = &html[open_end..close_start];
        let (summary, content) = summary_and_content(inner);
        return details_block_from_parts(open, summary, content, state.details_depth);
    }
    let inner = &html[open_end..];
    let (summary, first_content) = summary_and_content(inner);
    let mut blocks = Vec::new();
    state.details_depth += 1;
    if let Some(split_at) = find_first_unmatched_details_open(first_content) {
        let before = first_content[..split_at].trim_matches('\n');
        if !before.trim().is_empty() {
            blocks.extend(parse_document_depth(before, state.details_depth));
        }
        let remainder = first_content[split_at..].to_owned();
        if let Some(nested) = parse_details_html(remainder, events, state) {
            blocks.push(nested);
        }
    } else {
        let first = first_content.trim_matches('\n');
        if !first.trim().is_empty() {
            blocks.extend(parse_document_depth(first, state.details_depth));
        }
    }
    parse_details_tail(events, state, &mut blocks);
    state.details_depth -= 1;
    Some(AstBlock::Details { summary, open, blocks })
}

fn blockquote_alert(kind: Option<BlockQuoteKind>) -> Option<&'static str> {
    kind.map(|kind| match kind {
        BlockQuoteKind::Note => "note",
        BlockQuoteKind::Tip => "tip",
        BlockQuoteKind::Important => "important",
        BlockQuoteKind::Warning => "warning",
        BlockQuoteKind::Caution => "caution",
    })
}

fn heading_level(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn parse_block_from_start(
    tag: Tag<'_>,
    events: &mut MarkdownEvents<'_>,
    state: &mut ParseState,
) -> Option<AstBlock> {
    match tag {
        Tag::Paragraph => Some(AstBlock::Paragraph {
            spans: parse_inline_scope(events, &TagEnd::Paragraph, InlineState::default()),
        }),
        Tag::Heading { level, .. } => {
            let end = TagEnd::Heading(level);
            Some(AstBlock::Heading {
                level: heading_level(level),
                spans: parse_inline_scope(events, &end, InlineState::default()),
            })
        }
        Tag::CodeBlock(kind) => Some(parse_code_block(events, kind, state)),
        Tag::BlockQuote(kind) => {
            let end = TagEnd::BlockQuote(kind);
            Some(AstBlock::Blockquote {
                alert: blockquote_alert(kind),
                blocks: parse_blocks(events, Some(end), state),
            })
        }
        Tag::List(start) => Some(parse_list(events, start, state)),
        Tag::Table(alignments) => Some(parse_table(events, alignments)),
        Tag::FootnoteDefinition(label) => Some(AstBlock::Footnote {
            label: label.into_string(),
            blocks: parse_blocks(events, Some(TagEnd::FootnoteDefinition), state),
        }),
        Tag::HtmlBlock => {
            let html = collect_html_block(events);
            parse_details_html(html, events, state)
        }
        Tag::MetadataBlock(kind) => {
            skip_until(events, TagEnd::MetadataBlock(kind));
            None
        }
        _ => None,
    }
}

fn parse_blocks(
    events: &mut MarkdownEvents<'_>,
    end: Option<TagEnd>,
    state: &mut ParseState,
) -> Vec<AstBlock> {
    let mut blocks = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::End(tag) if end.as_ref() == Some(&tag) => break,
            event if is_loose_inline(&event) => {
                blocks.push(AstBlock::Paragraph {
                    spans: parse_tight_paragraph(event, events),
                });
            }
            Event::Start(tag) => {
                if let Some(block) = parse_block_from_start(tag, events, state) {
                    blocks.push(block);
                }
                drain_pending_html(events, state, &mut blocks);
            }
            Event::Rule => blocks.push(AstBlock::Rule),
            _ => {}
        }
    }
    blocks
}

fn parse_document_depth(source: &str, depth: usize) -> Vec<AstBlock> {
    let parser = Parser::new_ext(source, parser_options());
    let mut events = parser.peekable();
    parse_blocks(&mut events, None, &mut ParseState::new(source, depth))
}

fn parse_document(source: &str) -> Vec<AstBlock> {
    parse_document_depth(source, 0)
}

fn mask_markdown_frontmatter(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut start = 0usize;
    if bytes.starts_with(b"\xef\xbb\xbf") {
        start = 3;
    }
    if bytes.len() < start + 4 || &bytes[start..start + 3] != b"---" {
        return source.to_owned();
    }
    let first_line_end = match source[start..].find('\n').map(|offset| start + offset) {
        Some(end) => end,
        None => return source.to_owned(),
    };
    if !source[start + 3..first_line_end]
        .bytes()
        .all(|byte| matches!(byte, b' ' | b'\t'))
    {
        return source.to_owned();
    }

    let mut line_start = first_line_end + 1;
    while line_start <= source.len() {
        let line_end = source[line_start..]
            .find('\n')
            .map_or(source.len(), |offset| line_start + offset);
        let line = &source[line_start..line_end];
        let trimmed = line.trim_end_matches([' ', '\t']);
        if (trimmed == "---" || trimmed == "...")
            && trimmed
                .bytes()
                .all(|byte| matches!(byte, b'-' | b'.' | b' ' | b'\t'))
        {
            let mask_end = line_end;
            let mut masked = String::with_capacity(source.len());
            for character in source[..mask_end].chars() {
                if character == '\n' {
                    masked.push('\n');
                } else {
                    masked.push(' ');
                }
            }
            masked.push_str(&source[mask_end..]);
            return masked;
        }
        if line_end == source.len() {
            break;
        }
        line_start = line_end + 1;
    }
    source.to_owned()
}

fn push_boolean(out: &mut String, key: &str, value: bool) {
    if value {
        out.push_str(",\"");
        out.push_str(key);
        out.push_str("\":true");
    }
}

fn push_optional_string(out: &mut String, key: &str, value: &Option<String>) {
    if let Some(value) = value {
        out.push_str(",\"");
        out.push_str(key);
        out.push_str("\":");
        push_json_string(out, value);
    }
}

fn push_span_json(out: &mut String, span: &AstSpan) {
    out.push_str("{\"text\":");
    push_json_string(out, &span.text);
    push_boolean(out, "bold", span.bold);
    push_boolean(out, "italic", span.italic);
    push_boolean(out, "strike", span.strike);
    push_boolean(out, "code", span.code);
    push_optional_string(out, "href", &span.href);
    push_optional_string(out, "title", &span.title);
    push_optional_string(out, "imageSrc", &span.image_src);
    push_optional_string(out, "imageAlt", &span.image_alt);
    push_optional_string(out, "footnoteRef", &span.footnote_ref);
    out.push('}');
}

fn push_spans_json(out: &mut String, spans: &[AstSpan]) {
    out.push('[');
    for (index, span) in spans.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_span_json(out, span);
    }
    out.push(']');
}

fn push_highlight_token_json(out: &mut String, piece: &HighlightPiece<'_>) {
    if piece.text.is_empty() {
        return;
    }
    out.push_str("{\"text\":");
    push_json_string(out, piece.text);
    if let Some(style) = piece.style {
        if let Some(fg) = style.fg {
            out.push_str(",\"fg\":");
            push_json_string(out, fg);
        }
        push_boolean(out, "bold", style.bold);
        push_boolean(out, "italic", style.italic);
    }
    out.push('}');
}

fn push_highlighted_lines_json(out: &mut String, raw_code: &str, lang: Option<&str>) {
    let highlighted = lang.and_then(|lang| highlight_lines(raw_code, lang));
    out.push('[');
    if let Some(lines) = highlighted {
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
                push_highlight_token_json(out, piece);
            }
            out.push(']');
        }
    } else {
        for (line_index, line) in raw_code.split('\n').enumerate() {
            if line_index > 0 {
                out.push(',');
            }
            out.push('[');
            if !line.is_empty() {
                out.push_str("{\"text\":");
                push_json_string(out, line);
                out.push('}');
            }
            out.push(']');
        }
    }
    out.push(']');
}

fn alignment_name(alignment: Alignment) -> &'static str {
    match alignment {
        Alignment::None => "none",
        Alignment::Left => "left",
        Alignment::Center => "center",
        Alignment::Right => "right",
    }
}

fn push_blocks_json(out: &mut String, blocks: &[AstBlock]) {
    out.push('[');
    for (index, block) in blocks.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_block_json(out, block);
    }
    out.push(']');
}

fn push_block_json(out: &mut String, block: &AstBlock) {
    match block {
        AstBlock::Heading { level, spans } => {
            out.push_str("{\"kind\":\"heading\",\"level\":");
            out.push_str(level.to_string().as_str());
            out.push_str(",\"spans\":");
            push_spans_json(out, spans);
            out.push('}');
        }
        AstBlock::Paragraph { spans } => {
            out.push_str("{\"kind\":\"paragraph\",\"spans\":");
            push_spans_json(out, spans);
            out.push('}');
        }
        AstBlock::CodeBlock {
            lang,
            title,
            closed,
            raw_code,
        } => {
            out.push_str("{\"kind\":\"code_block\",\"lang\":");
            match lang {
                Some(lang) => push_json_string(out, lang),
                None => out.push_str("null"),
            }
            out.push_str(",\"title\":");
            match title {
                Some(title) => push_json_string(out, title),
                None => out.push_str("null"),
            }
            out.push_str(",\"closed\":");
            out.push_str(if *closed { "true" } else { "false" });
            out.push_str(",\"rawCode\":");
            push_json_string(out, raw_code);
            out.push_str(",\"highlightedLines\":");
            push_highlighted_lines_json(out, raw_code, lang.as_deref());
            out.push('}');
        }
        AstBlock::Blockquote { alert, blocks } => {
            out.push_str("{\"kind\":\"blockquote\"");
            if let Some(alert) = alert {
                out.push_str(",\"alert\":");
                push_json_string(out, alert);
            }
            out.push_str(",\"blocks\":");
            push_blocks_json(out, blocks);
            out.push('}');
        }
        AstBlock::List {
            ordered,
            start,
            items,
        } => {
            out.push_str("{\"kind\":\"list\",\"ordered\":");
            out.push_str(if *ordered { "true" } else { "false" });
            if *ordered {
                out.push_str(",\"start\":");
                out.push_str(start.to_string().as_str());
            }
            out.push_str(",\"items\":[");
            for (item_index, item) in items.iter().enumerate() {
                if item_index > 0 {
                    out.push(',');
                }
                out.push('{');
                if let Some(checked) = item.checked {
                    out.push_str("\"checked\":");
                    out.push_str(if checked { "true" } else { "false" });
                    out.push(',');
                }
                out.push_str("\"blocks\":");
                push_blocks_json(out, &item.blocks);
                out.push('}');
            }
            out.push_str("]}");
        }
        AstBlock::Table {
            alignments,
            header,
            rows,
        } => {
            out.push_str("{\"kind\":\"table\",\"alignments\":[");
            for (index, alignment) in alignments.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_json_string(out, alignment_name(*alignment));
            }
            out.push_str("],\"header\":[");
            for (index, cell) in header.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_spans_json(out, cell);
            }
            out.push_str("],\"rows\":[");
            for (row_index, row) in rows.iter().enumerate() {
                if row_index > 0 {
                    out.push(',');
                }
                out.push('[');
                for (cell_index, cell) in row.iter().enumerate() {
                    if cell_index > 0 {
                        out.push(',');
                    }
                    push_spans_json(out, cell);
                }
                out.push(']');
            }
            out.push_str("]}");
        }
        AstBlock::Rule => out.push_str("{\"kind\":\"rule\"}"),
        AstBlock::Details {
            summary,
            open,
            blocks,
        } => {
            out.push_str("{\"kind\":\"details\",\"summary\":");
            push_spans_json(out, summary);
            out.push_str(",\"open\":");
            out.push_str(if *open { "true" } else { "false" });
            out.push_str(",\"blocks\":");
            push_blocks_json(out, blocks);
            out.push('}');
        }
        AstBlock::Footnote { label, blocks } => {
            out.push_str("{\"kind\":\"footnote\",\"label\":");
            push_json_string(out, label);
            out.push_str(",\"blocks\":");
            push_blocks_json(out, blocks);
            out.push('}');
        }
    }
}

fn serialize_document(blocks: &[AstBlock]) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("{\"blocks\":");
    push_blocks_json(&mut out, blocks);
    out.push('}');
    out
}

pub(crate) fn render_markdown_ast_json(source: &str, streaming: bool) -> String {
    let normalized = normalize_line_endings(source);
    let masked = mask_markdown_frontmatter(&normalized);
    let stabilized = if streaming {
        stabilize_streaming_source(&masked)
    } else {
        masked
    };
    let blocks = parse_document(&stabilized);
    serialize_document(&blocks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn ast(source: &str) -> Value {
        serde_json::from_str(&render_markdown_ast_json(source, false)).expect("valid AST JSON")
    }

    fn streaming_ast(source: &str) -> Value {
        serde_json::from_str(&render_markdown_ast_json(source, true)).expect("valid streaming AST")
    }

    fn blocks(value: &Value) -> &[Value] {
        value["blocks"].as_array().expect("blocks array")
    }

    #[test]
    fn emits_structured_blocks_and_inline_link_destinations() {
        let value = ast(
            "# Title\n\nHello **bold** [file](file:///tmp/a.ts:12:3) <t3-thread://v2/env/thread>.\n\n---",
        );
        let items = blocks(&value);
        assert_eq!(items[0]["kind"], "heading");
        assert_eq!(items[0]["level"], 1);
        assert_eq!(items[1]["kind"], "paragraph");
        assert_eq!(items[2]["kind"], "rule");
        let spans = items[1]["spans"].as_array().unwrap();
        assert!(
            spans
                .iter()
                .any(|span| span["bold"] == true && span["text"] == "bold")
        );
        assert!(
            spans
                .iter()
                .any(|span| { span["text"] == "file" && span["href"] == "file:///tmp/a.ts:12:3" })
        );
        assert!(spans.iter().any(|span| {
            span["text"] == "t3-thread://v2/env/thread"
                && span["href"] == "t3-thread://v2/env/thread"
        }));
    }

    #[test]
    fn emits_alerts_task_lists_tables_and_footnotes() {
        let value = ast(
            "> [!WARNING]\n> careful\n\n- [x] done\n- [ ] pending\n\n| A | B |\n| :- | -: |\n| 1 | 2 |\n\nnote[^x]\n\n[^x]: footnote",
        );
        let items = blocks(&value);
        assert_eq!(items[0]["kind"], "blockquote");
        assert_eq!(items[0]["alert"], "warning");
        assert_eq!(items[1]["kind"], "list");
        assert_eq!(items[1]["items"][0]["checked"], true);
        assert_eq!(items[1]["items"][1]["checked"], false);
        assert_eq!(items[2]["kind"], "table");
        assert_eq!(items[2]["alignments"][0], "left");
        assert_eq!(items[2]["alignments"][1], "right");
        assert_eq!(items[4]["kind"], "footnote");
        assert_eq!(items[4]["label"], "x");
    }

    #[test]
    fn masks_yaml_frontmatter_before_parsing() {
        for source in [
            "---\ntitle: x\n---\n\n# Visible",
            "\u{feff}---\ntitle: x\n---\n\n# Visible",
        ] {
            let value = ast(source);
            let items = blocks(&value);
            assert_eq!(items.len(), 1);
            assert_eq!(items[0]["kind"], "heading");
            assert_eq!(items[0]["spans"][0]["text"], "Visible");
        }
    }

    #[test]
    fn emits_raw_code_and_highlighted_tokens() {
        let value = ast("```ts\nconst x: number = 1;\n```");
        let block = &blocks(&value)[0];
        assert_eq!(block["kind"], "code_block");
        assert_eq!(block["lang"], "ts");
        assert_eq!(block["rawCode"], "const x: number = 1;");
        let lines = block["highlightedLines"].as_array().unwrap();
        assert_eq!(lines.len(), 1);
        assert!(
            lines[0]
                .as_array()
                .unwrap()
                .iter()
                .any(|token| { token["fg"].as_str().is_some_and(|fg| fg.starts_with('#')) })
        );
    }

    #[test]
    fn streaming_unclosed_fence_and_partial_inline_markup_are_stabilized() {
        let fence = streaming_ast("```ts\nconst x: number = 1;\n");
        assert_eq!(blocks(&fence)[0]["kind"], "code_block");
        assert!(
            blocks(&fence)[0]["rawCode"]
                .as_str()
                .unwrap()
                .contains("const x")
        );

        let inline = streaming_ast("hello **wor");
        let block = &blocks(&inline)[0];
        assert_eq!(block["kind"], "paragraph");
        assert!(
            block["spans"]
                .as_array()
                .unwrap()
                .iter()
                .any(|span| { span["text"] == "wor" && span["bold"] == true })
        );
    }

    #[test]
    fn tight_list_items_keep_inline_markup_and_nested_lists() {
        let value = ast("- **bold** item\n  - nested\n- [x] done");
        let list = &blocks(&value)[0];
        assert_eq!(list["kind"], "list");
        let first_spans = list["items"][0]["blocks"][0]["spans"].as_array().unwrap();
        assert!(
            first_spans
                .iter()
                .any(|span| span["text"] == "bold" && span["bold"] == true)
        );
        assert_eq!(list["items"][0]["blocks"][1]["kind"], "list");
        assert_eq!(list["items"][1]["checked"], true);

        let loose = ast("- [x] done\n\n  continuation\n- [ ] next");
        let loose_list = &blocks(&loose)[0];
        assert_eq!(loose_list["items"][0]["checked"], true);
        assert_eq!(loose_list["items"][1]["checked"], false);
        assert_eq!(
            loose_list["items"][0]["blocks"][1]["spans"][0]["text"],
            "continuation"
        );
    }

    #[test]
    fn preserves_unicode_text_and_images() {
        let value = ast("Xin chào 世界 👋 ![alt *text*](images/a.png \"title\")");
        let spans = blocks(&value)[0]["spans"].as_array().unwrap();
        assert!(spans.iter().any(|span| {
            span["text"]
                .as_str()
                .is_some_and(|text| text.contains("Xin chào"))
        }));
        assert!(spans.iter().any(|span| {
            span["imageSrc"] == "images/a.png"
                && span["imageAlt"] == "alt text"
                && span["title"] == "title"
        }));
    }
    #[test]
    fn emits_code_fence_title_and_closed_state() {
        let closed = ast("```ts title=\"foo.ts\"\nconst x = 1;\n```");
        let block = &blocks(&closed)[0];
        assert_eq!(block["lang"], "ts");
        assert_eq!(block["title"], "foo.ts");
        assert_eq!(block["closed"], true);

        let open = streaming_ast("```ts\nconst x = 1;\n");
        assert_eq!(blocks(&open)[0]["closed"], false);
    }

    #[test]
    fn parses_details_summary_and_nested_markdown() {
        let value = ast("<details>\n<summary>More **info**</summary>\n\ninside **bold**\n\n</details>");
        let block = &blocks(&value)[0];
        assert_eq!(block["kind"], "details");
        assert_eq!(block["open"], false);
        assert_eq!(block["summary"][0]["text"], "More ");
        assert_eq!(block["summary"][1]["text"], "info");
        assert_eq!(block["summary"][1]["bold"], true);
        assert_eq!(block["blocks"][0]["kind"], "paragraph");
        assert_eq!(block["blocks"][0]["spans"][1]["text"], "bold");
        assert_eq!(block["blocks"][0]["spans"][1]["bold"], true);

        let open = ast("<details open><summary>Open</summary>\n\nbody\n\n</details>");
        assert_eq!(blocks(&open)[0]["open"], true);
    }

    #[test]
    fn unclosed_details_with_multibyte_content_does_not_panic() {
        let source = "<details>\n<summary>S</summary>\n\n<div>日本語 x</div>\n";
        let value = ast(source);
        assert_eq!(blocks(&value)[0]["kind"], "details");
        let streaming = streaming_ast(source);
        assert_eq!(blocks(&streaming)[0]["kind"], "details");
    }

    #[test]
    fn indented_code_and_pre_backticks_do_not_close_streaming_fence() {
        let indented = streaming_ast("    ```\n    not a fence\n\n```ts\nconst x = 1;\n");
        let fence = blocks(&indented).iter().find(|block| block["lang"] == "ts").expect("ts fence");
        assert_eq!(fence["closed"], false);

        let pre = streaming_ast("<pre>\n```\n</pre>\n\n```ts\nconst x = 1;\n");
        let fence = blocks(&pre).iter().find(|block| block["lang"] == "ts").expect("ts fence");
        assert_eq!(fence["closed"], false);

        let closed = streaming_ast("    ```\n\n```ts\nconst x = 1;\n```\n");
        let fence = blocks(&closed).iter().find(|block| block["lang"] == "ts").expect("ts fence");
        assert_eq!(fence["closed"], true);
    }

    #[test]
    fn closes_details_after_multiline_html_and_nested_details() {
        let multi = ast("<details><summary>Outer</summary>\n\n<div>body</div>\n</details>\n\nafter");
        let multi_blocks = blocks(&multi);
        assert_eq!(multi_blocks.len(), 2);
        assert_eq!(multi_blocks[0]["kind"], "details");
        assert_eq!(multi_blocks[1]["kind"], "paragraph");
        assert_eq!(multi_blocks[1]["spans"][0]["text"], "after");

        let nested = ast(
            "<details><summary>Outer</summary>\n<details><summary>Inner</summary>\n\ninner body\n\n</details>\n\nouter body\n\n</details>\n\nafter outer",
        );
        let nested_blocks = blocks(&nested);
        assert_eq!(nested_blocks.len(), 2);
        assert_eq!(nested_blocks[0]["kind"], "details");
        assert_eq!(nested_blocks[0]["blocks"][0]["kind"], "details");
        assert_eq!(nested_blocks[0]["blocks"][0]["blocks"][0]["spans"][0]["text"], "inner body");
        assert_eq!(nested_blocks[0]["blocks"][1]["spans"][0]["text"], "outer body");
        assert_eq!(nested_blocks[1]["spans"][0]["text"], "after outer");

        let adjacent_closes = ast(
            "<details><summary>Outer</summary>\n<details><summary>Inner</summary>\n\ninner only\n\n</details>\n</details>\n\nsibling",
        );
        let adj_blocks = blocks(&adjacent_closes);
        assert_eq!(adj_blocks.len(), 2);
        assert_eq!(adj_blocks[0]["kind"], "details");
        assert_eq!(adj_blocks[0]["blocks"][0]["kind"], "details");
        assert_eq!(adj_blocks[1]["spans"][0]["text"], "sibling");
    }

    #[test]
    fn unclosed_details_inside_list_or_blockquote_does_not_swallow_siblings() {
        let list_md = "- <details><summary>Unclosed</summary>\n\n  inside\n- second item\n";
        let list_ast = ast(list_md);
        let list_items = blocks(&list_ast)[0]["items"].as_array().expect("list items");
        assert_eq!(list_items.len(), 2);
        assert_eq!(list_items[0]["blocks"][0]["kind"], "details");
        assert_eq!(list_items[1]["blocks"][0]["spans"][0]["text"], "second item");

        let quote_md = "> <details><summary>Unclosed</summary>\n>\n> quoted\n\noutside quote\n";
        let quote_ast = ast(quote_md);
        let quote_blocks = blocks(&quote_ast);
        assert_eq!(quote_blocks.len(), 2);
        assert_eq!(quote_blocks[0]["kind"], "blockquote");
        assert_eq!(quote_blocks[1]["kind"], "paragraph");
        assert_eq!(quote_blocks[1]["spans"][0]["text"], "outside quote");
    }

    #[test]
    fn preserves_markdown_immediately_after_closing_details_without_blank_line() {
        let single_line_para = ast("<details><summary>x</summary>y</details>\ntext after");
        let b1 = blocks(&single_line_para);
        assert_eq!(b1.len(), 2);
        assert_eq!(b1[0]["kind"], "details");
        assert_eq!(b1[1]["kind"], "paragraph");
        assert_eq!(b1[1]["spans"][0]["text"], "text after");

        let multi_block_para = ast("<details><summary>x</summary>\n\nbody\n\n</details>\ntext after next line");
        let b2 = blocks(&multi_block_para);
        assert_eq!(b2.len(), 2);
        assert_eq!(b2[0]["kind"], "details");
        assert_eq!(b2[1]["kind"], "paragraph");
        assert_eq!(b2[1]["spans"][0]["text"], "text after next line");

        let trailing_list = ast("<details><summary>x</summary>y</details>\n- a\n- b");
        let b3 = blocks(&trailing_list);
        assert_eq!(b3.len(), 2);
        assert_eq!(b3[0]["kind"], "details");
        assert_eq!(b3[1]["kind"], "list");
        assert_eq!(b3[1]["items"].as_array().unwrap().len(), 2);

        let nested_trailing = ast(
            "<details><summary>Outer</summary>\n\n<details><summary>Inner</summary>y</details>\ntext after inner\n\n</details>",
        );
        let b4 = blocks(&nested_trailing);
        assert_eq!(b4.len(), 1);
        assert_eq!(b4[0]["kind"], "details");
        assert_eq!(b4[0]["blocks"].as_array().unwrap().len(), 2);
        assert_eq!(b4[0]["blocks"][0]["kind"], "details");
        assert_eq!(b4[0]["blocks"][1]["kind"], "paragraph");
        assert_eq!(b4[0]["blocks"][1]["spans"][0]["text"], "text after inner");
    }
}
