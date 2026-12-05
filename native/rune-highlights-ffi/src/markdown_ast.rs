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

fn code_block_lang(kind: &CodeBlockKind<'_>) -> Option<String> {
    match kind {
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
    }
}

fn parse_code_block(events: &mut MarkdownEvents<'_>, kind: CodeBlockKind<'_>) -> AstBlock {
    let lang = code_block_lang(&kind);
    let mut code = String::new();
    while let Some(event) = events.next() {
        match event {
            Event::Text(text) | Event::Html(text) => code.push_str(&text),
            Event::End(TagEnd::CodeBlock) => break,
            _ => {}
        }
    }
    let raw_code = code.strip_suffix('\n').unwrap_or(&code).to_owned();
    AstBlock::CodeBlock { lang, raw_code }
}

fn parse_list_item(events: &mut MarkdownEvents<'_>) -> AstListItem {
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
                if let Some(block) = parse_block_from_start(tag, events) {
                    blocks.push(block);
                }
            }
            _ => {}
        }
    }
    AstListItem { checked, blocks }
}

fn parse_list(events: &mut MarkdownEvents<'_>, start: Option<u64>) -> AstBlock {
    let mut items = Vec::new();
    while let Some(event) = events.next() {
        match event {
            Event::Start(Tag::Item) => items.push(parse_list_item(events)),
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

fn parse_block_from_start(tag: Tag<'_>, events: &mut MarkdownEvents<'_>) -> Option<AstBlock> {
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
        Tag::CodeBlock(kind) => Some(parse_code_block(events, kind)),
        Tag::BlockQuote(kind) => {
            let end = TagEnd::BlockQuote(kind);
            Some(AstBlock::Blockquote {
                alert: blockquote_alert(kind),
                blocks: parse_blocks(events, Some(end)),
            })
        }
        Tag::List(start) => Some(parse_list(events, start)),
        Tag::Table(alignments) => Some(parse_table(events, alignments)),
        Tag::FootnoteDefinition(label) => Some(AstBlock::Footnote {
            label: label.into_string(),
            blocks: parse_blocks(events, Some(TagEnd::FootnoteDefinition)),
        }),
        Tag::HtmlBlock => {
            skip_until(events, TagEnd::HtmlBlock);
            None
        }
        Tag::MetadataBlock(kind) => {
            skip_until(events, TagEnd::MetadataBlock(kind));
            None
        }
        _ => None,
    }
}

fn parse_blocks(events: &mut MarkdownEvents<'_>, end: Option<TagEnd>) -> Vec<AstBlock> {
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
                if let Some(block) = parse_block_from_start(tag, events) {
                    blocks.push(block);
                }
            }
            Event::Rule => blocks.push(AstBlock::Rule),
            _ => {}
        }
    }
    blocks
}

fn parse_document(source: &str) -> Vec<AstBlock> {
    let parser = Parser::new_ext(source, parser_options());
    let mut events = parser.peekable();
    parse_blocks(&mut events, None)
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
        AstBlock::CodeBlock { lang, raw_code } => {
            out.push_str("{\"kind\":\"code_block\",\"lang\":");
            match lang {
                Some(lang) => push_json_string(out, lang),
                None => out.push_str("null"),
            }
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
}
