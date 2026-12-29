#include <ghostty/vt.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  GhosttyTerminal terminal;
  GhosttyRenderState render;
} T3Vt;

typedef struct {
  uint8_t *data;
  size_t len;
  size_t cap;
  bool failed;
} Json;

static void json_reserve(Json *json, size_t extra) {
  if (json->failed) return;
  if (json->len + extra + 1 <= json->cap) return;
  size_t cap = json->cap == 0 ? 4096 : json->cap;
  while (json->len + extra + 1 > cap) cap *= 2;
  uint8_t *next = (uint8_t *)realloc(json->data, cap);
  if (!next) {
    free(json->data);
    json->data = NULL;
    json->cap = json->len = 0;
    json->failed = true;
    return;
  }
  json->data = next;
  json->cap = cap;
}

static void json_append_len(Json *json, const void *data, size_t len) {
  json_reserve(json, len);
  if (json->failed) return;
  memcpy(json->data + json->len, data, len);
  json->len += len;
  json->data[json->len] = 0;
}

static void json_append(Json *json, const char *text) {
  json_append_len(json, text, strlen(text));
}

static void json_format(Json *json, const char *format, ...) {
  if (json->failed) return;
  va_list args;
  va_start(args, format);
  va_list copy;
  va_copy(copy, args);
  int len = vsnprintf(NULL, 0, format, copy);
  va_end(copy);
  if (len < 0) {
    va_end(args);
    json->failed = true;
    return;
  }
  json_reserve(json, (size_t)len);
  if (!json->failed) {
    vsnprintf((char *)json->data + json->len, json->cap - json->len, format, args);
    json->len += (size_t)len;
  }
  va_end(args);
}

static void json_string(Json *json, const uint8_t *text, size_t len) {
  json_append(json, "\"");
  for (size_t i = 0; i < len; i += 1) {
    uint8_t c = text[i];
    if (c == '"' || c == '\\') {
      json_format(json, "\\%c", c);
    } else if (c == '\n') {
      json_append(json, "\\n");
    } else if (c == '\r') {
      json_append(json, "\\r");
    } else if (c == '\t') {
      json_append(json, "\\t");
    } else if (c < 0x20) {
      json_format(json, "\\u%04x", c);
    } else {
      json_append_len(json, text + i, 1);
    }
  }
  json_append(json, "\"");
}

static void json_style_color(Json *json, const char *name, GhosttyStyleColor color) {
  if (color.tag == GHOSTTY_STYLE_COLOR_RGB) {
    json_format(json, ",\"%s\":\"#%02x%02x%02x\"", name,
                color.value.rgb.r, color.value.rgb.g, color.value.rgb.b);
  } else if (color.tag == GHOSTTY_STYLE_COLOR_PALETTE) {
    json_format(json, ",\"%s\":%u", name, (unsigned)color.value.palette);
  }
}

static bool same_style(const GhosttyStyle *a, const GhosttyStyle *b) {
  return a->flags == b->flags &&
         a->fg_color.tag == b->fg_color.tag &&
         a->fg_color.value.rgb.r == b->fg_color.value.rgb.r &&
         a->fg_color.value.rgb.g == b->fg_color.value.rgb.g &&
         a->fg_color.value.rgb.b == b->fg_color.value.rgb.b &&
         a->bg_color.tag == b->bg_color.tag &&
         a->bg_color.value.rgb.r == b->bg_color.value.rgb.r &&
         a->bg_color.value.rgb.g == b->bg_color.value.rgb.g &&
         a->bg_color.value.rgb.b == b->bg_color.value.rgb.b;
}

static void json_open_span(Json *json) {
  json_append(json, "{\"text\":\"");
}

static void json_text_byte(Json *json, uint8_t c) {
  if (c == '"' || c == '\\') json_format(json, "\\%c", c);
  else if (c == '\n') json_append(json, "\\n");
  else if (c == '\r') json_append(json, "\\r");
  else if (c == '\t') json_append(json, "\\t");
  else if (c < 0x20) json_format(json, "\\u%04x", c);
  else json_append_len(json, &c, 1);
}

static void json_close_span(Json *json, const GhosttyStyle *style) {
  json_append(json, "\"");
  json_style_color(json, "fg", style->fg_color);
  json_style_color(json, "bg", style->bg_color);
  if (style->flags & GHOSTTY_STYLE_FLAG_BOLD) json_append(json, ",\"bold\":true");
  if (style->flags & GHOSTTY_STYLE_FLAG_FAINT) json_append(json, ",\"dim\":true");
  if (style->flags & GHOSTTY_STYLE_FLAG_ITALIC) json_append(json, ",\"italic\":true");
  if (GHOSTTY_STYLE_UNDERLINE(*style) != 0) json_append(json, ",\"underline\":true");
  if (style->flags & GHOSTTY_STYLE_FLAG_INVERSE) json_append(json, ",\"inverse\":true");
  if (style->flags & GHOSTTY_STYLE_FLAG_STRIKETHROUGH) json_append(json, ",\"strikethrough\":true");
  json_append(json, "}");
}

void *t3_vt_new(uint16_t cols, uint16_t rows) {
  T3Vt *vt = (T3Vt *)calloc(1, sizeof(T3Vt));
  if (!vt) return NULL;
  if (ghostty_terminal_new(NULL, &vt->terminal, cols, rows) != GHOSTTY_SUCCESS) {
    free(vt);
    return NULL;
  }
  if (ghostty_render_state_new(NULL, &vt->render) != GHOSTTY_SUCCESS) {
    ghostty_terminal_free(vt->terminal);
    free(vt);
    return NULL;
  }
  return vt;
}

void t3_vt_free(void *handle) {
  T3Vt *vt = (T3Vt *)handle;
  if (!vt) return;
  ghostty_render_state_free(vt->render);
  ghostty_terminal_free(vt->terminal);
  free(vt);
}

int t3_vt_resize(void *handle, uint16_t cols, uint16_t rows) {
  T3Vt *vt = (T3Vt *)handle;
  if (!vt) return GHOSTTY_INVALID_VALUE;
  return ghostty_terminal_resize(vt->terminal, cols, rows, 0, 0);
}

void t3_vt_feed(void *handle, const uint8_t *data, size_t len) {
  T3Vt *vt = (T3Vt *)handle;
  if (!vt || (!data && len > 0)) return;
  ghostty_terminal_vt_write(vt->terminal, data, len);
}

int t3_vt_scroll_viewport(void *handle, intptr_t delta) {
  T3Vt *vt = (T3Vt *)handle;
  if (!vt) return GHOSTTY_INVALID_VALUE;
  GhosttyTerminalScrollViewport behavior = {0};
  behavior.tag = GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA;
  behavior.value.delta = delta;
  return ghostty_terminal_scroll_viewport(vt->terminal, behavior);
}

typedef struct {
  GhosttyStyle style;
  uint8_t text[256];
  size_t len;
} CellText;

/* Reads what a cell draws. A cell nothing was written to is a space; the second half of a wide character has no text. */
static bool read_cell(GhosttyRenderStateRowCells cells, uint16_t x, CellText *out) {
  if (ghostty_render_state_row_cells_select(cells, x) != GHOSTTY_SUCCESS) return false;
  out->style = (GhosttyStyle){0};
  ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, &out->style);
  GhosttyBuffer utf8 = {out->text, sizeof(out->text), 0};
  if (ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, &utf8) == GHOSTTY_SUCCESS && utf8.len > 0) {
    out->len = utf8.len;
    return true;
  }
  GhosttyCell raw = 0;
  GhosttyCellWide wide = GHOSTTY_CELL_WIDE_NARROW;
  ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW, &raw);
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide);
  out->text[0] = ' ';
  out->len = wide == GHOSTTY_CELL_WIDE_SPACER_TAIL ? 0 : 1;
  /* Erasing with a background color keeps the color in the cell, not in its style. */
  GhosttyCellContentTag content = GHOSTTY_CELL_CONTENT_CODEPOINT;
  ghostty_cell_get(raw, GHOSTTY_CELL_DATA_CONTENT_TAG, &content);
  if (content == GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE) {
    out->style.bg_color.tag = GHOSTTY_STYLE_COLOR_PALETTE;
    ghostty_cell_get(raw, GHOSTTY_CELL_DATA_COLOR_PALETTE, &out->style.bg_color.value.palette);
  } else if (content == GHOSTTY_CELL_CONTENT_BG_COLOR_RGB) {
    out->style.bg_color.tag = GHOSTTY_STYLE_COLOR_RGB;
    ghostty_cell_get(raw, GHOSTTY_CELL_DATA_COLOR_RGB, &out->style.bg_color.value.rgb);
  }
  return true;
}

uint8_t *t3_vt_snapshot_json(void *handle, size_t *out_len) {
  T3Vt *vt = (T3Vt *)handle;
  if (!vt || !out_len) return NULL;
  *out_len = 0;
  if (ghostty_render_state_update(vt->render, vt->terminal) != GHOSTTY_SUCCESS) return NULL;

  uint16_t cols = 0, rows = 0;
  bool cursor_visible = true;
  uint16_t cursor_x = 0, cursor_y = 0;
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_COLS, &cols);
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_ROWS, &rows);
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_CURSOR_VISIBLE, &cursor_visible);
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_CURSOR_X, &cursor_x);
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &cursor_y);
  GhosttyTerminalScrollbar scrollbar = {0, 0, 0};
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_SCROLLBAR, &scrollbar);
  int screen = 0;
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &screen);
  GhosttyString title = {NULL, 0};
  ghostty_terminal_get(vt->terminal, GHOSTTY_TERMINAL_DATA_TITLE, &title);

  Json json = {0};
  json_append(&json, "{\"lines\":[");
  GhosttyRenderStateRowIterator row_iterator = NULL;
  GhosttyRenderStateRowCells cells = NULL;
  bool have_rows = ghostty_render_state_row_iterator_new(NULL, &row_iterator) == GHOSTTY_SUCCESS;
  bool have_cells = ghostty_render_state_row_cells_new(NULL, &cells) == GHOSTTY_SUCCESS;
  if (have_rows && ghostty_render_state_get(vt->render, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, &row_iterator) == GHOSTTY_SUCCESS) {
    bool first_row = true;
    size_t emitted_rows = 0;
    while (ghostty_render_state_row_iterator_next(row_iterator)) {
      int32_t viewport_y = 0;
      ghostty_render_state_row_get(row_iterator, GHOSTTY_RENDER_STATE_ROW_DATA_VIEWPORT_Y, &viewport_y);
      if (viewport_y < 0 || viewport_y >= rows) continue;
      if (!first_row) json_append(&json, ",");
      first_row = false;
      emitted_rows += 1;
      json_append(&json, "[");
      if (have_cells && ghostty_render_state_row_get(row_iterator, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, &cells) == GHOSTTY_SUCCESS) {
        int32_t last_significant = -1;
        CellText cell;
        for (uint16_t x = 0; x < cols; x += 1) {
          if (!read_cell(cells, x, &cell)) break;
          if (cell.len > 1 || (cell.len == 1 && cell.text[0] != ' ') || cell.style.flags != 0 ||
              cell.style.fg_color.tag != GHOSTTY_STYLE_COLOR_NONE || cell.style.bg_color.tag != GHOSTTY_STYLE_COLOR_NONE) {
            last_significant = (int32_t)x;
          }
        }
        bool open = false;
        bool has_span = false;
        GhosttyStyle current = {0};
        for (int32_t x = 0; x <= last_significant; x += 1) {
          if (!read_cell(cells, (uint16_t)x, &cell)) break;
          if (cell.len == 0) continue;
          if (!open || !same_style(&current, &cell.style)) {
            if (open) json_close_span(&json, &current);
            if (has_span) json_append(&json, ",");
            json_open_span(&json);
            current = cell.style;
            open = true;
            has_span = true;
          }
          for (size_t i = 0; i < cell.len; i += 1) json_text_byte(&json, cell.text[i]);
        }
        if (open) json_close_span(&json, &current);
      }
      json_append(&json, "]");
    }
    while (emitted_rows < rows) {
      if (!first_row) json_append(&json, ",");
      json_append(&json, "[]");
      first_row = false;
      emitted_rows += 1;
    }
  }
  if (cells) ghostty_render_state_row_cells_free(cells);
  if (row_iterator) ghostty_render_state_row_iterator_free(row_iterator);
  json_append(&json, "],\"cols\":");
  json_format(&json, "%u", cols);
  json_format(&json, ",\"rows\":%u", rows);
  json_format(&json, ",\"cursor\":{\"x\":%u,\"y\":%u,\"visible\":%s}", cursor_x, cursor_y, cursor_visible ? "true" : "false");
  uint64_t scrollback = scrollbar.total > scrollbar.len ? scrollbar.total - scrollbar.len : 0;
  json_format(&json, ",\"scrollbackLines\":%llu", (unsigned long long)scrollback);
  json_format(&json, ",\"alternateScreen\":%s", screen == 1 ? "true" : "false");
  if (title.ptr && title.len > 0) {
    json_append(&json, ",\"title\":");
    json_string(&json, title.ptr, title.len);
  }
  json_append(&json, "}");

  if (json.failed || json.len == 0) {
    free(json.data);
    return NULL;
  }
  *out_len = json.len;
  return json.data;
}

void t3_vt_free_snapshot(uint8_t *data, size_t len) {
  (void)len;
  free(data);
}
