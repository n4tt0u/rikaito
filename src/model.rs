use std::collections::{BTreeMap, HashSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct Question {
    /// Unique identifier for the question, used as the key in `UserResponse.answers`.
    pub id: String,
    /// Prompt text shown to the user.
    pub text: String,
    /// Optional list of selectable choices shown as quick-pick buttons. Never duplicate these built-in replies or their synonyms. Non-matrix questions show them in this order: `詳しく` (the user wants more explanation, so re-present the same question with added explanation), `他の案` (for number questions keep the numeric field and show candidates in body_html without options; otherwise keep the original options and add new ones), `おまかせ` (the user delegates the decision; the AI decides the answer, states it and proceeds unless facts or explicit approval are required), `無回答` (end that question without an answer and do not ask it again). Empty answers carry none of these meanings.
    #[serde(default)]
    pub options: Option<Vec<String>>,
    /// Set true for multiple distinct choices plus a free-text supplement. Requires distinct nonblank options. Cannot be used with matrix.
    #[serde(default)]
    pub multiple: bool,
    /// Rank all distinct nonblank options from highest to lowest priority. Cannot combine with multiple or matrix. Example: {"id":"priority","text":"Rank","ranking":true,"options":["A","B","C"]}.
    #[serde(default)]
    pub ranking: bool,
    /// Give consecutive questions the same nonblank matrix ID and identical ordered options to show a compact single-choice grid. Each row has its own question ID. No free text or built-in replies. Empty answers mean undecided.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matrix: Option<String>,
    /// Single 1–5 rating, e.g. {"1":"分かりにくい","5":"分かりやすい"}. Omit options, multiple, ranking and matrix. Returns the scale alongside a string score, quick reply or empty string.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<Rating>,
    /// Ask for one integer with a unit, e.g. {"unit":"人","min":0,"max":100}. Omit options, multiple, ranking, rating and matrix. Bounds are optional and inclusive. Use at most 15 digits excluding the minus sign for bounds and values. Answers contain unit, value (exact decimal integer string or null) and quick (built-in reply or null). A quick reply requires null value. Both null mean blank.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<NumberSpec>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Rating {
    #[serde(rename = "1")]
    pub low: String,
    #[serde(rename = "5")]
    pub high: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct BodySection {
    pub id: String,
    pub html: String,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SectionUpdate {
    pub session_id: String,
    pub turn_id: u64,
    pub section_id: String,
    pub html: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct NumberSpec {
    pub unit: String,
    /// Inclusive lower bound, up to 15 decimal digits.
    pub min: Option<i64>,
    /// Inclusive upper bound, up to 15 decimal digits.
    pub max: Option<i64>,
}

impl NumberSpec {
    fn accepts(&self, value: &str) -> bool {
        let digits = value.strip_prefix('-').unwrap_or(value);
        (1..=15).contains(&digits.len())
            && digits.bytes().all(|b| b.is_ascii_digit())
            && value.parse::<i64>().is_ok_and(|n| {
                self.min.is_none_or(|min| n >= min) && self.max.is_none_or(|max| n <= max)
            })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct ScreenPayload {
    /// Screen title shown in the browser header.
    pub title: String,
    /// Optional HTML content (explanations, tables, SVG diagrams, etc.). Rendered on a dark theme by default (with a light-mode toggle); `<style>` tags are always stripped by the sanitizer, and `style` attributes are stripped outside free zones (`<div class="free">`, where inline `style` is allowed conditionally on descendant elements). For inline SVG diagrams, do not draw white/light background rectangles or hardcode light-mode colors (such as `#fff`, `#f8fafc`, or `#333`)—instead use `currentColor` or the built-in theme CSS variables in `fill`, `stroke`, `color`, and `stop-color`: `var(--diagram-bg)`, `var(--diagram-surface)`, `var(--diagram-border)`, `var(--diagram-text)`, `var(--diagram-muted)`, and accent pairs `var(--diagram-blue)`/`var(--diagram-blue-bg)`, `var(--diagram-green)`/`var(--diagram-green-bg)`, `var(--diagram-yellow)`/`var(--diagram-yellow-bg)`, `var(--diagram-purple)`/`var(--diagram-purple-bg)`, `var(--diagram-red)`/`var(--diagram-red-bg)`. Images can be embedded directly as `<img src="data:image/png;base64,...">` (png, jpeg, gif, or webp; about 6 MB decoded per image at most) so a screen stays self-contained without external fetches; the sanitizer rejects SVG data URIs and every other data type. Charts can be declared without hand-drawing SVG: put JSON in `<pre class="chart">...</pre>` — `{"type":"bar","labels":["A","B"],"series":[{"name":"Sales","values":[3,5]}]}` — and the page renders it as a themed SVG chart with axes, ticks, and a legend (types: `bar`, `line`, `area`, `pie` with `"donut": true` for a ring, and `scatter` whose series carry `"points": [[x, y], ...]` instead of `values`); a block whose JSON is invalid stays visible as its source text. Inside JSON string values, escape `<` as `\u003c` so the data survives HTML parsing. Keep charts within 48 labels and 5 series (a pie uses its first series only) and 400 points per scatter series; labels and series names up to 60 characters, an optional `title` up to 80. Diagrams can also be written in Mermaid syntax inside `<pre class="mermaid">...</pre>` (flowcharts, sequence diagrams, and other Mermaid diagram types); the page renders them as themed SVG diagrams, and a block whose Mermaid syntax is invalid stays visible as its source text. In quadrantChart, wrap Japanese (non-ASCII) labels in double quotes (e.g. `x-axis "低" --> "高"`). Figures (inline SVGs, embedded images, charts, and Mermaid diagrams) are displayed inline in the body as-is without tap-to-zoom or a figure-specific editor. To draw on figures or anywhere on the screen, a user enters whole-page drawing mode from the header Draw button, where the toolbar offers drawing tools (a freehand pen, a rectangle, or a straight line) with no color choice. Shapes are `pen` (polyline `points`), `rect` (normalized opposite corners `from`/`to`) or `line` (endpoints `from`/`to`). Whole-page drawings arrive in the 'submitted' wait result or as 'comment' threads in `page_drawing` (`PageDrawing`) with `shapes`, `ref_width` and `ref_height`: coordinates are [x, y] pairs in 0..1 relative to the whole `#body-content` box (width × full scroll height) at draw time, where `ref_width`/`ref_height` are reference pixel dimensions (metadata only, not part of thread identity — page-drawing comments use `thread.page_drawing` with `start=0, end=0` and match by normalized `shapes` only). Note that page drawings can drift if layout reflows, share the 20,000-point budget, and `page_drawing` and any `drawings`/`drawing` anchor are mutually exclusive per submission or comment. Any stored `drawing` comment threads on a figure continue to render over that figure and stay tappable. Code blocks written as `<pre><code class="language-rust">...</code></pre>` are syntax-highlighted on the page (languages: rust, javascript, typescript, python, json, bash, html, css; aliases: rs, js, ts, py, sh, shell, xml); a block with an unsupported language stays plain text, and text comments work inside code blocks exactly as on other text. A unified diff written inside `<pre class="diff">...</pre>` is shown with added, removed, hunk-header, and file-header lines colored. Tables support three enhancements: `<table class="sortable">` (requires `<thead>` with `<th>` headers and `<tbody>`) lets the user click a column header to sort rows ascending and click again to toggle descending (numeric comparison when all non-empty cells in the column are numbers, string comparison otherwise, with empty cells always last); `<td>` or `<th>` cells can carry semantic color classes `cell-good` (good), `cell-warn` (warning), `cell-bad` (danger), or `cell-accent` (highlight); and `<span class="spark">3,5,2,8</span>` renders an inline SVG line sparkline (or `<span class="spark spark-bar">...</span>` for a bar chart) from 2 to 64 comma- or whitespace-separated numbers, leaving invalid content as source text (sparklines are display-only and cannot receive text comments). Side-by-side comparison layouts use `<div class="cols">`, where each direct child element becomes an equal-width column (the same markup works for 2 or 3 columns to compare options, products, or before/after states), for example `<div class="cols"><div><h3>Option A</h3><p>...</p></div><div><h3>Option B</h3><p>...</p></div></div>`. Follow these rules: wrap each column in an allowed block element such as `<div>`, and never place bare text, bare figures (`img` or `svg` directly under `.cols`), or disallowed tags directly inside `.cols` (disallowed tags are unwrapped by the sanitizer and break the column layout, and bare figures should be wrapped to preserve the drawing coordinate contract); at narrow widths (640px or below), columns stack vertically, so refer to columns by heading name rather than "left" or "right" (e.g., "as noted under Option B"); nesting `.cols` inside `.cols` is discouraged, and 2 to 3 columns is the intended range; comments and drawings follow document order (left-to-right when wide, top-to-bottom when stacked). Figures, tables, and charts can also go inside columns, though wide tables with many columns or detailed charts are easier to read outside `.cols`. Tabbed panels use `<div class="tabs">`, where each direct child element becomes a panel and only one panel is shown at a time, with a tab bar labeled from each panel's first heading (h2-h4), for example `<div class="tabs"><div><h3>Pricing</h3><p>...</p></div><div><h3>Steps</h3><p>...</p></div></div>`. Follow these rules: wrap each panel in an allowed block element such as `<div>`, and never place bare text, bare figures (`img` or `svg`), `<pre class="chart">` or `<pre class="mermaid">` blocks, or disallowed tags directly inside `.tabs` (disallowed tags are unwrapped by the sanitizer and split panels, and chart/mermaid blocks are replaced at render time and would lose their panel); a panel without a heading is labeled `セクションN` automatically; headings stay inside their panels, so refer to panels by heading name; comments and drawings keep document order across panels; new comments can only be made on the visible panel; opening a comment thread that sits in a hidden panel from the comment list switches to that panel automatically; text inside hidden panels is not searchable with the browser's find-in-page. Numbered step lists use `<ol class="steps">` with one `<li>` per step (an `ol`, not a `div`), rendered as numbered panels that are all visible at once, for example `<ol class="steps"><li><h3>Prepare</h3><p>...</p></li><li><h3>Run</h3><p>...</p></li></ol>`; an optional `start` attribute on the `ol` shifts the numbering, and lists nested inside a step keep their ordinary list styling. Adding the `paged` class (`<ol class="steps paged">`) instead shows one step at a time with prev/next buttons and a position indicator, so only the current step is visible: new comments can only be made on the visible step, a selection spanning a hidden step is rejected, and opening a thread that sits in a hidden step from the comment list switches to that step automatically; text inside hidden steps is likewise not searchable with the browser's find-in-page. Prefer the static form by default and use the paged form only when the reader should follow the steps strictly in order. Free zones use `<div class="free">` (or any allowed HTML element carrying the `free` class token) as a display-only area where descendant elements may use inline `style` attributes (for example `<div class="free"><div style="padding:12px;background:var(--diagram-surface)">...</div></div>`). Follow these rules: `style` attributes outside `.free` and on the `.free` element itself are stripped (put `style` on inner elements), and `<style>` tags are always stripped even inside `.free`; an entire `style` attribute is dropped if its value contains a backslash, CSS comment (`/*`), `@`, external-fetch or unsafe CSS function (`url(`, `image-set(`, `src(`, `cross-fade(`, `element(`, `expression(`, `javascript:`, `behavior`, `-moz-binding`), custom property declaration (`--x: ...`), `var()` not starting with `var(--diagram-`, or `position: fixed`/`position: sticky`; use `var(--diagram-text|muted|border|surface|bg)` and `var(--diagram-blue|green|yellow|purple|red)` (with `-bg` fills) for theme-adaptive colors; for animations, call the built-in keyframes `free-fade-up`, `free-pulse`, or `free-slide-in` from inline `style` `animation` (SVG SMIL animations are not supported); video and audio use `<video src="https://..." controls>` or `<audio src="https://..." controls>` with `https:` URLs only (no `data:` URIs; `poster` is allowed on `video` with `https:` only; `<source>` is not allowed—put `src` directly on the media element; `autoplay`, `loop`, and `muted` are stripped); text inside `.free` is display-only and cannot receive comments (so never put prose meant for discussion or commenting inside `.free`), whereas figures inside `.free` are counted in document order so any stored drawing threads stay visible and tappable, and whole-page drawings can annotate over them like any other content; for math, render LaTeX to SVG and embed it as inline SVG (client-side JS such as KaTeX does not run).
    /// For revised prose, mark only edits: `<ins class="revision">added</ins>`, `<del class="revision">removed</del>`, or `<span class="revision"><del>old</del><ins>new</ins></span>`. Deleted text stays visible with a strikethrough.
    #[serde(default)]
    pub body_html: Option<String>,
    /// Ordered independent HTML fragments instead of body_html. Use unique nonblank IDs without surrounding whitespace to enable rikaito_update_section after submission.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<BodySection>,
    /// Text, matrix and rating answers are strings. Multiple and ranking answers are {selected: string[], supplement: string, quick: string|null}. Built-in replies use quick, clear selected and keep the supplement. A ranking lists each option exactly once, highest priority first, or [] for no ranking.
    #[serde(default)]
    pub questions: Vec<Question>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct PresentRequest {
    #[serde(flatten)]
    pub screen: ScreenPayload,
    /// Omit for normal continuation. Only on explicit user request with no active session, use "new" for a separate dialogue, "latest" for the newest unexpired record, or {"record_id":"..."} for the 再開ID shown in history. Failed restores never start another dialogue.
    #[serde(default)]
    pub session: SessionChoice,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum SessionChoice {
    #[default]
    Continue,
    New,
    Latest,
    RecordId(String),
}

impl From<ScreenPayload> for PresentRequest {
    fn from(screen: ScreenPayload) -> Self {
        Self {
            screen,
            session: SessionChoice::Continue,
        }
    }
}

#[cfg(test)]
impl PresentRequest {
    pub fn with_session(mut self, session: SessionChoice) -> Self {
        self.session = session;
        self
    }
}

impl ScreenPayload {
    pub fn validate(&self) -> Result<(), String> {
        if self.body_html.is_some() && !self.sections.is_empty() {
            return Err("use either sections or body_html".into());
        }
        let mut ids = HashSet::new();
        for section in &self.sections {
            if section.id.is_empty() || section.id.trim() != section.id || !ids.insert(&section.id)
            {
                return Err(format!("invalid or duplicate section ID: {:?}", section.id));
            }
        }
        let mut seen_ids = HashSet::with_capacity(self.questions.len());
        let mut matrices = HashSet::new();
        for (index, question) in self.questions.iter().enumerate() {
            if question.id.trim().is_empty() {
                return Err(format!("questions[{index}].id must not be empty"));
            }
            if question.text.trim().is_empty() {
                return Err(format!("questions[{index}].text must not be empty"));
            }
            if let Some(spec) = &question.number
                && (question.multiple
                    || question.ranking
                    || question.rating.is_some()
                    || question.matrix.is_some()
                    || question.options.is_some()
                    || spec.unit.trim().is_empty()
                    || [spec.min, spec.max]
                        .into_iter()
                        .flatten()
                        .any(|n| n.unsigned_abs() > 999_999_999_999_999)
                    || matches!((spec.min, spec.max), (Some(min), Some(max)) if min > max))
            {
                return Err(format!(
                    "questions[{index}].number requires a unit, ordered bounds of up to 15 digits and no options, multiple, ranking, rating or matrix"
                ));
            }
            if let Some(scale) = &question.rating
                && (question.multiple
                    || question.ranking
                    || question.matrix.is_some()
                    || question.options.is_some()
                    || scale.low.trim().is_empty()
                    || scale.high.trim().is_empty())
            {
                return Err(format!(
                    "questions[{index}].rating requires nonblank labels for 1 and 5 and excludes options, multiple, ranking and matrix"
                ));
            }
            if question.multiple || question.ranking {
                if question.matrix.is_some() || (question.multiple && question.ranking) {
                    return Err(format!(
                        "questions[{index}] cannot combine multiple, ranking or matrix"
                    ));
                }
                let options = question.options.as_deref().unwrap_or_default();
                let mut seen = HashSet::new();
                if options.is_empty()
                    || options.iter().any(|opt| {
                        opt.trim().is_empty()
                            || QUICK_REPLIES.contains(&opt.trim())
                            || !seen.insert(opt)
                    })
                {
                    return Err(format!(
                        "questions[{index}] requires distinct nonblank options excluding quick replies"
                    ));
                }
            }
            if let Some(matrix) = &question.matrix {
                let options = question.options.as_deref().unwrap_or_default();
                let mut labels = HashSet::new();
                if matrix.trim().is_empty()
                    || options.is_empty()
                    || options.iter().any(|label| {
                        label.is_empty()
                            || label.trim() != label
                            || label.contains('\r')
                            || !labels.insert(label)
                    })
                {
                    return Err(format!(
                        "questions[{index}] requires a nonblank matrix ID and distinct nonempty options without surrounding whitespace or CR"
                    ));
                }
                if !matrices.insert(matrix) {
                    let previous = &self.questions[index - 1];
                    if previous.matrix != question.matrix || previous.options != question.options {
                        return Err(format!(
                            "questions[{index}] must continue matrix {matrix:?} with identical ordered options"
                        ));
                    }
                }
            }
            if !seen_ids.insert(question.id.as_str()) {
                return Err(format!("duplicate question id: {:?}", question.id));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Idle,
    AwaitingInput,
    Submitted,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloseReason {
    UserEnded,
    TabClosed,
    AiClosed,
    IdleTimeout,
    ServerDied,
}

/// One shape drawn on a figure, in the figure's relative coordinate
/// space (each coordinate 0.0 to 1.0), so the shape
/// stays in place at any display size. The `kind` tag says how to read
/// the coordinates: a freehand `pen` polyline (a single point is a
/// dot), a `rect` between opposite corners (stored normalized: `from`
/// is the smaller-x / smaller-y corner), or a straight `line` between
/// its two endpoints. Drawings carry no color: the page paints every
/// shape in one fixed style — a light core with a dark outline — that
/// stays visible on any background, so there is nothing to choose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DrawShape {
    Pen { points: Vec<(f64, f64)> },
    Rect { from: (f64, f64), to: (f64, f64) },
    Line { from: (f64, f64), to: (f64, f64) },
}

impl DrawShape {
    /// How many payload points this shape spends against the drawing
    /// caps: a pen spends its polyline length, the corner shapes spend
    /// their two defining points.
    pub fn point_count(&self) -> usize {
        match self {
            DrawShape::Pen { points } => points.len(),
            DrawShape::Rect { .. } | DrawShape::Line { .. } => 2,
        }
    }
}

/// The drawing a user made on one figure: a set of pen / rectangle /
/// line shapes. Returned with the turn's submitted response, and also
/// used as the anchor of a comment thread written on the drawing.
/// `target` is the ordinal of the figure among all figures in the body
/// (inline `svg`, embedded `img`, chart blocks, and Mermaid blocks) in
/// document order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct FigureDrawing {
    pub target: usize,
    pub shapes: Vec<DrawShape>,
}

/// A drawing made directly over the whole page (`#body-content` box,
/// width × full scroll height) of the screen as displayed when the user
/// drew: a set of pen / rectangle / line shapes with coordinates in that
/// box's relative 0.0..=1.0 space. `ref_width` and `ref_height` record
/// the pixel size of that box at draw time as metadata for the presenting
/// side to interpret the reference frame; they are NOT part of thread
/// identity (identity is the shapes only). A page drawing is an
/// annotation on the layout at draw time; positions can drift if the
/// layout reflows (to point at a specific figure, draw over that
/// figure as part of the page).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PageDrawing {
    pub shapes: Vec<DrawShape>,
    pub ref_width: f64,
    pub ref_height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommentThread {
    pub start: usize,
    pub end: usize,
    pub quote: String,
    /// Alternating user questions and assistant replies.
    pub messages: Vec<String>,
    /// Set for comments anchored to a drawing on a figure; `None` for
    /// text-range comments. Drawing threads keep `start` / `end` at 0
    /// and use `quote` as a short display label for the drawing's figure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawing: Option<FigureDrawing>,
    /// Set for comments anchored to a page-level drawing; `None`
    /// otherwise. Like figure-drawing threads, page-drawing threads keep
    /// `start` / `end` at 0 and use `quote` as a short display label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_drawing: Option<PageDrawing>,
}

#[derive(Debug, Clone, Deserialize, JsonSchema)]
pub struct CommentRequest {
    pub session_id: String,
    pub turn_id: u64,
    pub start: usize,
    pub end: usize,
    pub quote: String,
    pub revision: usize,
    pub message: String,
    /// Drawing anchor for comments on a drawing; copy `thread.drawing`
    /// from the wait result when replying to a drawing comment. Omit
    /// for text-range comments.
    #[serde(default)]
    pub drawing: Option<FigureDrawing>,
    /// Page-drawing anchor for comments on a page drawing; copy
    /// `thread.page_drawing` from the wait result when replying to a
    /// page-drawing comment. Mutually exclusive with `drawing`. Omit for
    /// text-range or figure-drawing comments.
    #[serde(default)]
    pub page_drawing: Option<PageDrawing>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionSnapshot {
    pub answer_revision: u64,
    pub withdrawn: Option<UserResponse>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_from: Option<u64>,
    pub answer_delivered: bool,
    pub progress: Option<String>,
    pub response: Option<UserResponse>,
    pub threads: Vec<CommentThread>,
    #[serde(default)]
    pub session_id: String,
    pub status: SessionStatus,
    pub turn_id: u64,
    pub screen: Option<ScreenPayload>,
}

const QUICK_REPLIES: [&str; 4] = ["詳しく", "他の案", "おまかせ", "無回答"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Answer {
    Text(String),
    Number {
        value: Option<String>,
        unit: String,
        quick: Option<String>,
    },
    Multiple {
        selected: Vec<String>,
        supplement: String,
        quick: Option<String>,
    },
}

impl From<&str> for Answer {
    fn from(text: &str) -> Self {
        Self::Text(text.to_owned())
    }
}

impl Question {
    pub fn checked_answer(&self, answer: Option<Answer>) -> Option<Answer> {
        if let Some(spec) = &self.number {
            let answer = answer.unwrap_or_else(|| Answer::Number {
                value: None,
                unit: spec.unit.clone(),
                quick: None,
            });
            let Answer::Number { value, unit, quick } = &answer else {
                return None;
            };
            return (unit == &spec.unit
                && value.as_deref().is_none_or(|v| spec.accepts(v))
                && quick
                    .as_deref()
                    .is_none_or(|q| value.is_none() && QUICK_REPLIES.contains(&q)))
            .then_some(answer);
        }
        let structured = self.multiple || self.ranking;
        let answer = answer.unwrap_or_else(|| {
            if structured {
                Answer::Multiple {
                    selected: vec![],
                    supplement: String::new(),
                    quick: None,
                }
            } else {
                "".into()
            }
        });
        match &answer {
            Answer::Text(value) if self.rating.is_some() => {
                (matches!(value.as_str(), "" | "1" | "2" | "3" | "4" | "5")
                    || QUICK_REPLIES.contains(&value.as_str()))
                .then_some(answer)
            }
            Answer::Text(_) if !structured => Some(answer),
            Answer::Multiple {
                selected, quick, ..
            } if structured => {
                let options = self.options.as_ref()?;
                let mut seen = HashSet::new();
                if self.ranking && !selected.is_empty() && selected.len() != options.len() {
                    return None;
                }
                if quick
                    .as_ref()
                    .is_some_and(|q| !selected.is_empty() || !QUICK_REPLIES.contains(&q.as_str()))
                    || selected
                        .iter()
                        .any(|s| !options.contains(s) || !seen.insert(s))
                {
                    return None;
                }
                Some(answer)
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RespondRequest {
    #[serde(default)]
    pub session_id: String,
    pub turn_id: u64,
    #[serde(default)]
    pub answers: BTreeMap<String, Answer>,
    #[serde(default)]
    pub note: String,
    /// Drawings the user made on the screen's figures (pen, rectangle,
    /// and line shapes). Empty when the user drew nothing, which keeps
    /// the response unchanged.
    #[serde(default)]
    pub drawings: Vec<FigureDrawing>,
    /// Drawing the user made directly over the whole `#body-content` box.
    /// Mutually exclusive with non-empty `drawings`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_drawing: Option<PageDrawing>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AnsweredQuestion {
    pub id: String,
    pub text: String,
    pub answer: Answer,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<Rating>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UserResponse {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub corrections: Vec<String>,
    pub title: String,
    pub answers: Vec<AnsweredQuestion>,
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_path: Option<std::path::PathBuf>,
    /// Drawings submitted with this response; omitted from the JSON
    /// when empty so a drawing-free response keeps its previous shape.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub drawings: Vec<FigureDrawing>,
    /// Page drawing submitted with this response; omitted from the JSON
    /// when absent so a drawing-free response keeps its previous shape.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_drawing: Option<PageDrawing>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum WaitResponse {
    Comment {
        session_id: String,
        turn_id: u64,
        revision: usize,
        thread: CommentThread,
    },
    Submitted {
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        corrections: Vec<String>,
        turn_id: u64,
        title: String,
        answers: Vec<AnsweredQuestion>,
        note: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        image_path: Option<std::path::PathBuf>,
        /// Drawings submitted with this response; omitted from the JSON
        /// when empty so a drawing-free result keeps its previous shape.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        drawings: Vec<FigureDrawing>,
        /// Page drawing submitted with this response; omitted from the JSON
        /// when absent so a drawing-free result keeps its previous shape.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page_drawing: Option<PageDrawing>,
    },
    Closed {
        turn_id: u64,
        reason: CloseReason,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresentResponse {
    pub session_id: String,
    pub turn_id: u64,
    pub url: String,
    pub wait_url: String,
    pub wait_executable: String,
    pub wait_args: Vec<String>,
    pub resumed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresentClosedResponse {
    pub status: SessionStatus,
    pub reason: CloseReason,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloseResponse {
    pub closed: bool,
    pub was_active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusResponse {
    pub active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub status: SessionStatus,
    pub turn_id: u64,
    pub title: Option<String>,
    pub url: Option<String>,
    pub connected_clients: usize,
    pub close_reason: Option<CloseReason>,
    pub elapsed_seconds: u64,
    pub resumable: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_excludes_other_question_modes() {
        use serde_json::json;
        for extra in [
            json!({"rating":{"1":"低","5":"高"}}),
            json!({"ranking":true,"options":["A","B"]}),
            json!({"multiple":true,"options":["A"]}),
            json!({"matrix":"grid","options":["A"]}),
            json!({"options":["A"]}),
        ] {
            let mut q = json!({"id":"n","text":"人数","number":{"unit":"人"}});
            q.as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let screen: ScreenPayload =
                serde_json::from_value(json!({"title":"T","questions":[q]})).unwrap();
            assert!(screen.validate().is_err(), "accepted {extra}");
        }
    }

    #[test]
    fn ranking_rejects_conflicting_modes_and_invalid_choices() {
        for fields in [
            serde_json::json!({"multiple":true,"options":["A","B"]}),
            serde_json::json!({"matrix":"m","options":["A","B"]}),
            serde_json::json!({"options":[]}),
            serde_json::json!({"options":["A","A"]}),
            serde_json::json!({"options":["A","おまかせ"]}),
        ] {
            let mut q = serde_json::json!({"id":"r","text":"Rank","ranking":true});
            q.as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            let screen: ScreenPayload =
                serde_json::from_value(serde_json::json!({"title":"T","questions":[q]})).unwrap();
            assert!(screen.validate().is_err());
        }
    }

    #[test]
    fn matrix_requires_matching_distinct_choices() {
        let mut screen: ScreenPayload = serde_json::from_value(serde_json::json!({
            "title":"判断", "questions":[
                {"id":"z","text":"案","matrix":"plans","options":["採用","保留"]},
                {"id":"a","text":"案","matrix":"plans","options":["採用","保留"]}
            ]
        }))
        .unwrap();
        assert!(screen.validate().is_ok());
        screen.questions[1].multiple = true;
        assert!(screen.validate().is_err());
        screen.questions[1].multiple = false;
        screen.questions[1].options.as_mut().unwrap().reverse();
        assert!(screen.validate().is_err());
        screen.questions.remove(0);
        screen.questions[0].options = Some(vec!["A".into(), "A".into()]);
        assert!(screen.validate().is_err());
        screen.questions[0].options = None;
        assert!(screen.validate().is_err());
    }

    #[test]
    fn session_status_and_close_reason_use_snake_case() {
        assert_eq!(
            serde_json::to_string(&SessionStatus::Idle).unwrap(),
            r#""idle""#
        );
        assert_eq!(
            serde_json::to_string(&SessionStatus::AwaitingInput).unwrap(),
            r#""awaiting_input""#
        );
        assert_eq!(
            serde_json::to_string(&SessionStatus::Submitted).unwrap(),
            r#""submitted""#
        );
        assert_eq!(
            serde_json::to_string(&SessionStatus::Closed).unwrap(),
            r#""closed""#
        );

        assert_eq!(
            serde_json::to_string(&CloseReason::UserEnded).unwrap(),
            r#""user_ended""#
        );
        assert_eq!(
            serde_json::to_string(&CloseReason::TabClosed).unwrap(),
            r#""tab_closed""#
        );
        assert_eq!(
            serde_json::to_string(&CloseReason::AiClosed).unwrap(),
            r#""ai_closed""#
        );
        assert_eq!(
            serde_json::to_string(&CloseReason::IdleTimeout).unwrap(),
            r#""idle_timeout""#
        );
        assert_eq!(
            serde_json::to_string(&CloseReason::ServerDied).unwrap(),
            r#""server_died""#
        );
    }

    #[test]
    fn status_response_roundtrips_json() {
        let active = StatusResponse {
            active: true,
            session_id: Some("sess-1".to_string()),
            status: SessionStatus::AwaitingInput,
            turn_id: 3,
            title: Some("画面のタイトル".to_string()),
            url: Some("http://127.0.0.1:18080/".to_string()),
            connected_clients: 2,
            close_reason: None,
            elapsed_seconds: 42,
            resumable: false,
        };
        let value = serde_json::to_value(&active).unwrap();
        assert_eq!(value["active"], true);
        assert_eq!(value["session_id"], "sess-1");
        assert_eq!(value["status"], "awaiting_input");
        assert_eq!(value["turn_id"], 3);
        assert_eq!(value["title"], "画面のタイトル");
        assert_eq!(value["url"], "http://127.0.0.1:18080/");
        assert_eq!(value["connected_clients"], 2);
        assert!(value["close_reason"].is_null());
        assert_eq!(value["elapsed_seconds"], 42);
        assert_eq!(value["resumable"], false);
        let roundtrip: StatusResponse = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, active);

        let closed = StatusResponse {
            active: false,
            session_id: None,
            status: SessionStatus::Closed,
            turn_id: 3,
            title: Some("画面のタイトル".to_string()),
            url: None,
            connected_clients: 0,
            close_reason: Some(CloseReason::IdleTimeout),
            elapsed_seconds: 10,
            resumable: true,
        };
        let closed_val = serde_json::to_value(&closed).unwrap();
        assert!(closed_val.get("session_id").is_none());
        assert_eq!(closed_val["close_reason"], "idle_timeout");
        assert!(closed_val["url"].is_null());
        assert_eq!(closed_val["resumable"], true);
        let roundtrip_closed: StatusResponse = serde_json::from_value(closed_val).unwrap();
        assert_eq!(roundtrip_closed, closed);
    }

    #[test]
    fn wait_response_present_response_and_close_response_roundtrip_json() {
        let answers = vec![AnsweredQuestion {
            rating: None,
            id: "q1".to_string(),
            text: "どちらの方式にしますか？".to_string(),
            answer: "案A".into(),
        }];
        let wait_submitted = WaitResponse::Submitted {
            corrections: vec![],
            turn_id: 3,
            title: "方式の確認".to_string(),
            answers,
            note: "進めてください".to_string(),
            image_path: None,
            drawings: vec![],
            page_drawing: None,
        };
        let submitted_json = serde_json::to_value(&wait_submitted).unwrap();
        assert_eq!(submitted_json["status"], "submitted");
        assert_eq!(submitted_json["turn_id"], 3);
        assert_eq!(submitted_json["title"], "方式の確認");
        assert_eq!(submitted_json["answers"][0]["id"], "q1");
        assert_eq!(
            submitted_json["answers"][0]["text"],
            "どちらの方式にしますか？"
        );
        assert_eq!(submitted_json["answers"][0]["answer"], "案A");
        let roundtrip_wait: WaitResponse = serde_json::from_value(submitted_json).unwrap();
        assert_eq!(roundtrip_wait, wait_submitted);

        let wait_closed = WaitResponse::Closed {
            turn_id: 3,
            reason: CloseReason::UserEnded,
        };
        let closed_json = serde_json::to_value(&wait_closed).unwrap();
        assert_eq!(closed_json["status"], "closed");
        assert_eq!(closed_json["turn_id"], 3);
        assert_eq!(closed_json["reason"], "user_ended");
        let roundtrip_closed: WaitResponse = serde_json::from_value(closed_json).unwrap();
        assert_eq!(roundtrip_closed, wait_closed);

        let present_resp = PresentResponse {
            session_id: "sess-1".to_string(),
            turn_id: 3,
            url: "http://127.0.0.1:54321/".to_string(),
            wait_url: "http://127.0.0.1:54321/api/wait?turn_id=3".to_string(),
            wait_executable: "/usr/local/bin/rikaito".to_string(),
            wait_args: vec![
                "wait".to_string(),
                "http://127.0.0.1:54321/api/wait?turn_id=3".to_string(),
            ],
            resumed: true,
        };
        let present_val = serde_json::to_value(&present_resp).unwrap();
        assert_eq!(present_val["session_id"], "sess-1");
        assert_eq!(present_val["resumed"], true);
        let roundtrip_present: PresentResponse = serde_json::from_value(present_val).unwrap();
        assert_eq!(roundtrip_present, present_resp);

        let close_resp = CloseResponse {
            closed: true,
            was_active: true,
        };
        let roundtrip_close: CloseResponse =
            serde_json::from_str(&serde_json::to_string(&close_resp).unwrap()).unwrap();
        assert_eq!(roundtrip_close, close_resp);
    }

    #[test]
    fn comment_thread_text_anchor_json_shape_has_no_anchor_fields() {
        let thread = CommentThread {
            start: 3,
            end: 9,
            quote: "quoted".to_string(),
            messages: vec!["質問".to_string()],
            drawing: None,
            page_drawing: None,
        };
        let value = serde_json::to_value(&thread).unwrap();
        assert_eq!(value["start"], 3);
        assert_eq!(value["end"], 9);
        assert_eq!(value["quote"], "quoted");
        assert!(
            value.get("pin").is_none(),
            "text threads must not gain a pin field: {value}"
        );
        assert!(
            value.get("drawing").is_none(),
            "text threads must not gain a drawing field: {value}"
        );
        assert!(
            value.get("page_drawing").is_none(),
            "text threads must not gain a page_drawing field: {value}"
        );
        let roundtrip: CommentThread = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, thread);

        // Older payloads without the fields still deserialize.
        let legacy: CommentThread =
            serde_json::from_str(r#"{"start":1,"end":2,"quote":"q","messages":[]}"#).unwrap();
        assert_eq!(legacy.drawing, None);
        assert_eq!(legacy.page_drawing, None);
    }

    #[test]
    fn comment_thread_with_drawing_roundtrips_json() {
        let drawing = FigureDrawing {
            target: 1,
            shapes: vec![
                DrawShape::Rect {
                    from: (0.1, 0.2),
                    to: (0.6, 0.8),
                },
                DrawShape::Pen {
                    points: vec![(0.2, 0.3), (0.4, 0.5)],
                },
            ],
        };
        let thread = CommentThread {
            start: 0,
            end: 0,
            quote: "図への描き込み".to_string(),
            messages: vec!["ここを囲ったのはなぜ？".to_string()],
            drawing: Some(drawing.clone()),
            page_drawing: None,
        };
        let value = serde_json::to_value(&thread).unwrap();
        assert_eq!(value["drawing"]["target"], 1);
        assert_eq!(value["drawing"]["shapes"][0]["kind"], "rect");
        assert_eq!(value["drawing"]["shapes"][1]["kind"], "pen");
        assert!(value.get("page_drawing").is_none());
        let roundtrip: CommentThread = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, thread);
        assert_eq!(roundtrip.drawing, Some(drawing));
    }

    #[test]
    fn comment_thread_with_page_drawing_roundtrips_json() {
        let page_drawing = PageDrawing {
            shapes: vec![
                DrawShape::Rect {
                    from: (0.1, 0.2),
                    to: (0.6, 0.8),
                },
                DrawShape::Pen {
                    points: vec![(0.2, 0.3), (0.4, 0.5)],
                },
            ],
            ref_width: 800.0,
            ref_height: 1200.0,
        };
        let thread = CommentThread {
            start: 0,
            end: 0,
            quote: "ページへの描き込み".to_string(),
            messages: vec!["この領域の意味は？".to_string()],
            drawing: None,
            page_drawing: Some(page_drawing.clone()),
        };
        let value = serde_json::to_value(&thread).unwrap();
        assert!(value.get("drawing").is_none());
        assert_eq!(value["page_drawing"]["ref_width"], 800.0);
        assert_eq!(value["page_drawing"]["ref_height"], 1200.0);
        assert_eq!(value["page_drawing"]["shapes"][0]["kind"], "rect");
        assert_eq!(value["page_drawing"]["shapes"][1]["kind"], "pen");
        let roundtrip: CommentThread = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, thread);
        assert_eq!(roundtrip.page_drawing, Some(page_drawing));
    }

    #[test]
    fn screen_payload_defaults_optional_fields() {
        let screen: ScreenPayload = serde_json::from_str(r#"{"title":"Overview"}"#).unwrap();
        assert_eq!(screen.title, "Overview");
        assert_eq!(screen.body_html, None);
        assert!(screen.questions.is_empty());
    }

    #[test]
    fn question_defaults_options_to_none() {
        let q: Question = serde_json::from_str(r#"{"id":"q1","text":"Any thoughts?"}"#).unwrap();
        assert_eq!(q.id, "q1");
        assert_eq!(q.text, "Any thoughts?");
        assert_eq!(q.options, None);
    }

    #[test]
    fn question_options_schema_documents_built_in_quick_replies() {
        let schema = schemars::schema_for!(Question);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["options"]["description"]
            .as_str()
            .expect("options schema should include a description");
        for label in ["詳しく", "他の案", "おまかせ", "無回答"] {
            assert!(
                desc.contains(label),
                "options description should document {label}: {desc}"
            );
        }
        for meaning in [
            "re-present the same question",
            "keep the original options",
            "decides the answer",
            "without an answer",
        ] {
            assert!(
                desc.contains(meaning),
                "options description should explain built-in quick replies ({meaning}): {desc}"
            );
        }
    }

    #[test]
    fn respond_request_defaults_answers_and_note() {
        let req: RespondRequest = serde_json::from_str(r#"{"turn_id":3}"#).unwrap();
        assert_eq!(req.turn_id, 3);
        assert!(req.answers.is_empty());
        assert_eq!(req.note, "");
    }

    #[test]
    fn screen_payload_generates_json_schema() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        assert_eq!(value["type"], "object");
        assert!(value["properties"]["title"].is_object());
        assert!(value["properties"]["body_html"].is_object());
        assert!(value["properties"]["questions"].is_object());
    }

    #[test]
    fn body_html_schema_documents_dark_default_and_diagram_theme_variables() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        let lower = desc.to_ascii_lowercase();
        assert!(lower.contains("dark"));
        assert!(lower.contains("light"));
        assert!(desc.contains("currentColor"));
        for token in [
            "--diagram-bg",
            "--diagram-surface",
            "--diagram-border",
            "--diagram-text",
            "--diagram-muted",
            "--diagram-blue",
            "--diagram-green",
            "--diagram-yellow",
            "--diagram-purple",
            "--diagram-red",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document {token}: {desc}"
            );
        }
    }

    #[test]
    fn body_html_schema_documents_charts() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        for token in [
            "<pre class=\"chart\">",
            "`bar`",
            "`line`",
            "`area`",
            "`pie`",
            "\"donut\": true",
            "`scatter`",
            "\"points\"",
            "invalid stays visible as its source text",
            "48 labels",
            "400 points",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document charts ({token}): {desc}"
            );
        }
    }

    #[test]
    fn body_html_schema_documents_mermaid_diagrams() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        assert!(
            desc.contains("Mermaid"),
            "body_html description should name Mermaid: {desc}"
        );
        assert!(
            desc.contains("<pre class=\"mermaid\">"),
            "body_html description should document the Mermaid block form: {desc}"
        );
    }

    #[test]
    fn body_html_schema_documents_inline_figures_and_page_drawing() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        for token in [
            "displayed inline in the body as-is",
            "without tap-to-zoom or a figure-specific editor",
            "whole-page drawing mode",
            "`page_drawing` (`PageDrawing`)",
            "freehand pen, a rectangle, or a straight line",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document figure interaction ({token}): {desc}"
            );
        }
        let lower = desc.to_ascii_lowercase();
        for obsolete in [
            "opens it enlarged",
            "enters edit mode",
            "leave edit mode or close the enlarged view",
            "prefer figure `drawings`",
            "clicking an embedded image opens it enlarged",
            "pencil",
            "lightbox",
            "pin tool",
        ] {
            assert!(
                !lower.contains(obsolete),
                "body_html description must not keep obsolete wording ({obsolete}): {desc}"
            );
        }
    }

    #[test]
    fn body_html_schema_documents_code_highlighting_and_diffs() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        for token in [
            "<pre><code class=\"language-",
            "syntax-highlighted",
            "<pre class=\"diff\">",
            "unified diff",
            "text comments work inside code blocks",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document code highlighting and diffs ({token}): {desc}"
            );
        }
    }

    #[test]
    fn body_html_schema_documents_prose_revisions() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .unwrap();
        for tag in ["ins", "del", "span"] {
            assert!(desc.contains(&format!(r#"<{tag} class="revision">"#)));
        }
        assert!(desc.contains("<del>old</del><ins>new</ins>"));
    }

    #[test]
    fn body_html_schema_documents_columns() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        for token in [
            "<div class=\"cols\">",
            "equal-width column",
            "allowed block element",
            "bare text",
            "640px",
            "stack vertically",
            "by heading name",
            "rather than \"left\" or \"right\"",
            "nesting `.cols` inside `.cols` is discouraged",
            "document order",
            "outside `.cols`",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document columns ({token}): {desc}"
            );
        }
    }

    #[test]
    fn body_html_schema_documents_tabs_and_steps() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        for token in [
            "<div class=\"tabs\">",
            "first heading (h2-h4)",
            "allowed block element",
            "<pre class=\"chart\">",
            "<pre class=\"mermaid\">",
            "セクションN",
            "refer to panels by heading name",
            "new comments can only be made on the visible panel",
            "switches to that panel automatically",
            "not searchable with the browser's find-in-page",
            "<ol class=\"steps\">",
            "an `ol`, not a `div`",
            "all visible at once",
            "shifts the numbering",
            "ordinary list styling",
            "<ol class=\"steps paged\">",
            "one step at a time",
            "only the current step is visible",
            "spanning a hidden step",
            "switches to that step automatically",
            "Prefer the static form by default",
            "strictly in order",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document tabs and steps ({token}): {desc}"
            );
        }
    }

    #[test]
    fn body_html_schema_documents_free_zones() {
        let schema = schemars::schema_for!(ScreenPayload);
        let value = serde_json::to_value(schema).unwrap();
        let desc = value["properties"]["body_html"]["description"]
            .as_str()
            .expect("body_html schema should include a description");
        for token in [
            "<div class=\"free\">",
            "`<style>` tags",
            "outside free zones",
            "on the `.free` element itself are stripped",
            "backslash",
            "`/*`",
            "`@`",
            "`url(`",
            "`image-set(`",
            "`--x: ...`",
            "var(--diagram-",
            "`position: fixed`",
            "`position: sticky`",
            "`free-fade-up`",
            "`free-pulse`",
            "`free-slide-in`",
            "SMIL",
            "<video src=\"https://...\" controls>",
            "<audio src=\"https://...\" controls>",
            "`poster`",
            "`<source>`",
            "`autoplay`",
            "`loop`",
            "`muted`",
            "display-only",
            "cannot receive comments",
            "figures inside `.free` are counted in document order",
            "stored drawing threads stay visible and tappable",
            "LaTeX",
            "KaTeX",
        ] {
            assert!(
                desc.contains(token),
                "body_html description should document free zones ({token}): {desc}"
            );
        }
        assert!(
            !desc.contains("excluded from figure ordinals"),
            "body_html description must not claim free-zone figures are excluded: {desc}"
        );
        assert!(
            !desc.to_ascii_lowercase().contains("pin tool"),
            "body_html description must not mention obsolete pin wording: {desc}"
        );
    }

    #[test]
    fn present_request_flattens_screen_fields_and_defaults_to_continue() {
        let req: PresentRequest = serde_json::from_str(r#"{"title":"Overview"}"#).unwrap();
        assert_eq!(req.screen.title, "Overview");
        assert_eq!(req.session, SessionChoice::Continue);

        let reopen_req: PresentRequest =
            serde_json::from_str(r#"{"title":"Resume","session":{"record_id":"abc"}}"#).unwrap();
        assert_eq!(reopen_req.screen.title, "Resume");
        assert_eq!(reopen_req.session, SessionChoice::RecordId("abc".into()));

        let schema = schemars::schema_for!(PresentRequest);
        let value = serde_json::to_value(schema).unwrap();
        assert_eq!(value["type"], "object");
        assert!(value["properties"]["title"].is_object());
        assert!(value["properties"]["body_html"].is_object());
        assert!(value["properties"]["questions"].is_object());
        assert!(value["properties"]["session"].is_object());
    }

    #[test]
    fn present_closed_response_roundtrip_json() {
        let closed = PresentClosedResponse {
            status: SessionStatus::Closed,
            reason: CloseReason::UserEnded,
            message: "Session already closed".to_string(),
        };
        let value = serde_json::to_value(&closed).unwrap();
        assert_eq!(value["status"], "closed");
        assert_eq!(value["reason"], "user_ended");
        assert_eq!(value["message"], "Session already closed");
        let roundtrip: PresentClosedResponse = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, closed);
    }

    #[test]
    fn screen_payload_validate_rejects_empty_and_duplicate_question_ids() {
        let valid = ScreenPayload {
            title: "Valid".to_string(),
            sections: vec![],
            body_html: None,
            questions: vec![
                Question {
                    id: "q1".to_string(),
                    text: "First".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                },
                Question {
                    id: "q2".to_string(),
                    text: "Second".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                },
            ],
        };
        assert!(valid.validate().is_ok());

        let empty_id = ScreenPayload {
            title: "Empty".to_string(),
            sections: vec![],
            body_html: None,
            questions: vec![Question {
                id: "   ".to_string(),
                text: "Blank".to_string(),
                multiple: false,
                ranking: false,
                matrix: None,
                rating: None,
                number: None,
                options: None,
            }],
        };
        assert!(empty_id.validate().is_err());

        let duplicate_id = ScreenPayload {
            title: "Dup".to_string(),
            sections: vec![],
            body_html: None,
            questions: vec![
                Question {
                    id: "q1".to_string(),
                    text: "First".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                },
                Question {
                    id: "q1".to_string(),
                    text: "Second".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                },
            ],
        };
        assert!(duplicate_id.validate().is_err());
    }

    #[test]
    fn respond_request_drawings_default_to_empty() {
        let req: RespondRequest = serde_json::from_str(r#"{"turn_id":3}"#).unwrap();
        assert!(req.drawings.is_empty());

        let with: RespondRequest = serde_json::from_str(
            r#"{"turn_id":3,"drawings":[{"target":1,"shapes":[{"kind":"pen","points":[[0.1,0.2],[0.3,0.4]]}]}]}"#,
        )
        .unwrap();
        assert_eq!(with.drawings.len(), 1);
        assert_eq!(with.drawings[0].target, 1);
        assert_eq!(
            with.drawings[0].shapes[0],
            DrawShape::Pen {
                points: vec![(0.1, 0.2), (0.3, 0.4)]
            }
        );
    }

    #[test]
    fn draw_shape_kinds_serialize_with_a_kind_tag_and_no_color() {
        let pen = DrawShape::Pen {
            points: vec![(0.1, 0.2)],
        };
        let value = serde_json::to_value(&pen).unwrap();
        assert_eq!(value["kind"], "pen");
        assert_eq!(value["points"][0][0], 0.1);
        assert!(
            value.get("color").is_none(),
            "shapes carry no color choice: {value}"
        );

        let rect = DrawShape::Rect {
            from: (0.1, 0.2),
            to: (0.6, 0.8),
        };
        let value = serde_json::to_value(&rect).unwrap();
        assert_eq!(value["kind"], "rect");
        assert_eq!(value["from"][0], 0.1);
        assert_eq!(value["to"][1], 0.8);

        let line = DrawShape::Line {
            from: (0.0, 1.0),
            to: (1.0, 0.0),
        };
        let value = serde_json::to_value(&line).unwrap();
        assert_eq!(value["kind"], "line");
        let roundtrip: DrawShape = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, line);

        assert_eq!(pen.point_count(), 1);
        assert_eq!(rect.point_count(), 2);
        assert_eq!(line.point_count(), 2);
    }

    #[test]
    fn figure_drawing_roundtrips_json() {
        let drawing = FigureDrawing {
            target: 2,
            shapes: vec![
                DrawShape::Pen {
                    points: vec![(0.1, 0.2), (0.3, 0.4)],
                },
                DrawShape::Line {
                    from: (0.5, 0.5),
                    to: (0.9, 0.1),
                },
            ],
        };
        let value = serde_json::to_value(&drawing).unwrap();
        assert_eq!(value["target"], 2);
        assert_eq!(value["shapes"][0]["kind"], "pen");
        assert_eq!(value["shapes"][0]["points"][1][0], 0.3);
        assert_eq!(value["shapes"][0]["points"][1][1], 0.4);
        assert_eq!(value["shapes"][1]["kind"], "line");
        assert_eq!(value["shapes"][1]["to"][0], 0.9);
        let roundtrip: FigureDrawing = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, drawing);
    }

    #[test]
    fn user_response_omits_drawings_when_empty_and_includes_them_when_present() {
        let empty = UserResponse {
            corrections: vec![],
            title: "T".to_string(),
            answers: vec![],
            note: String::new(),
            image_path: None,
            drawings: vec![],
            page_drawing: None,
        };
        assert_eq!(
            serde_json::to_string(&empty).unwrap(),
            r#"{"title":"T","answers":[],"note":""}"#,
            "a response without drawings must keep the exact legacy JSON shape"
        );
        let value = serde_json::to_value(&empty).unwrap();
        assert!(
            value.get("drawings").is_none(),
            "a response without drawings must keep the legacy JSON shape: {value}"
        );
        assert!(
            value.get("page_drawing").is_none(),
            "a response without page_drawing must keep the legacy JSON shape: {value}"
        );

        let with = UserResponse {
            corrections: vec![],
            title: "T".to_string(),
            answers: vec![],
            note: String::new(),
            image_path: None,
            drawings: vec![FigureDrawing {
                target: 0,
                shapes: vec![DrawShape::Pen {
                    points: vec![(0.25, 0.75)],
                }],
            }],
            page_drawing: None,
        };
        let value = serde_json::to_value(&with).unwrap();
        assert_eq!(value["drawings"][0]["target"], 0);
        assert_eq!(value["drawings"][0]["shapes"][0]["kind"], "pen");
        assert_eq!(value["drawings"][0]["shapes"][0]["points"][0][0], 0.25);
        assert!(value.get("page_drawing").is_none());

        let with_page = UserResponse {
            corrections: vec![],
            title: "T".to_string(),
            answers: vec![],
            note: String::new(),
            image_path: None,
            drawings: vec![],
            page_drawing: Some(PageDrawing {
                shapes: vec![DrawShape::Line {
                    from: (0.1, 0.2),
                    to: (0.8, 0.9),
                }],
                ref_width: 960.0,
                ref_height: 1440.0,
            }),
        };
        let value = serde_json::to_value(&with_page).unwrap();
        assert!(value.get("drawings").is_none());
        assert_eq!(value["page_drawing"]["ref_width"], 960.0);
        assert_eq!(value["page_drawing"]["ref_height"], 1440.0);
        assert_eq!(value["page_drawing"]["shapes"][0]["kind"], "line");
    }

    #[test]
    fn wait_submitted_drawings_default_and_roundtrip() {
        // Legacy payloads without the field still deserialize.
        let legacy: WaitResponse = serde_json::from_str(
            r#"{"status":"submitted","turn_id":3,"title":"T","answers":[],"note":""}"#,
        )
        .unwrap();
        match legacy {
            WaitResponse::Submitted {
                drawings,
                page_drawing,
                ..
            } => {
                assert!(drawings.is_empty());
                assert_eq!(page_drawing, None);
            }
            other => panic!("expected Submitted, got {other:?}"),
        }

        let submitted = WaitResponse::Submitted {
            corrections: vec![],
            turn_id: 3,
            title: "T".to_string(),
            answers: vec![],
            note: String::new(),
            image_path: None,
            drawings: vec![FigureDrawing {
                target: 1,
                shapes: vec![DrawShape::Pen {
                    points: vec![(0.0, 1.0)],
                }],
            }],
            page_drawing: None,
        };
        let value = serde_json::to_value(&submitted).unwrap();
        assert_eq!(value["drawings"][0]["target"], 1);
        assert!(value.get("page_drawing").is_none());
        let roundtrip: WaitResponse = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, submitted);

        let with_page = WaitResponse::Submitted {
            corrections: vec![],
            turn_id: 3,
            title: "T".to_string(),
            answers: vec![],
            note: String::new(),
            image_path: None,
            drawings: vec![],
            page_drawing: Some(PageDrawing {
                shapes: vec![DrawShape::Rect {
                    from: (0.1, 0.2),
                    to: (0.3, 0.4),
                }],
                ref_width: 800.0,
                ref_height: 1200.0,
            }),
        };
        let page_value = serde_json::to_value(&with_page).unwrap();
        assert!(page_value.get("drawings").is_none());
        assert_eq!(page_value["page_drawing"]["ref_width"], 800.0);
        let roundtrip_page: WaitResponse = serde_json::from_value(page_value).unwrap();
        assert_eq!(roundtrip_page, with_page);

        // An empty drawings list and absent page_drawing stay out of the serialized shape.
        let bare = WaitResponse::Submitted {
            corrections: vec![],
            turn_id: 3,
            title: "T".to_string(),
            answers: vec![],
            note: String::new(),
            image_path: None,
            drawings: vec![],
            page_drawing: None,
        };
        assert_eq!(
            serde_json::to_string(&bare).unwrap(),
            r#"{"status":"submitted","turn_id":3,"title":"T","answers":[],"note":""}"#
        );
        let value = serde_json::to_value(&bare).unwrap();
        assert!(value.get("drawings").is_none());
        assert!(value.get("page_drawing").is_none());
    }

    #[test]
    fn page_drawing_and_respond_request_roundtrip_json() {
        let page_drawing = PageDrawing {
            shapes: vec![
                DrawShape::Pen {
                    points: vec![(0.1, 0.2), (0.3, 0.4)],
                },
                DrawShape::Line {
                    from: (0.5, 0.5),
                    to: (0.9, 0.1),
                },
            ],
            ref_width: 720.5,
            ref_height: 1600.25,
        };
        let value = serde_json::to_value(&page_drawing).unwrap();
        assert_eq!(value["ref_width"], 720.5);
        assert_eq!(value["ref_height"], 1600.25);
        assert_eq!(value["shapes"][0]["kind"], "pen");
        assert_eq!(value["shapes"][1]["kind"], "line");
        let roundtrip: PageDrawing = serde_json::from_value(value).unwrap();
        assert_eq!(roundtrip, page_drawing);

        let bare_req: RespondRequest = serde_json::from_str(r#"{"turn_id":3}"#).unwrap();
        assert_eq!(bare_req.page_drawing, None);
        let bare_json = serde_json::to_value(&bare_req).unwrap();
        assert!(bare_json.get("page_drawing").is_none());

        let with_req = RespondRequest {
            session_id: "s1".to_string(),
            turn_id: 3,
            answers: BTreeMap::new(),
            note: String::new(),
            drawings: vec![],
            page_drawing: Some(page_drawing.clone()),
        };
        let with_json = serde_json::to_value(&with_req).unwrap();
        let roundtrip_req: RespondRequest = serde_json::from_value(with_json).unwrap();
        assert_eq!(roundtrip_req, with_req);

        let comment_req: CommentRequest = serde_json::from_str(
            r#"{"session_id":"s1","turn_id":1,"start":0,"end":0,"quote":"ページへの描き込み","revision":0,"message":"質問","page_drawing":{"shapes":[{"kind":"pen","points":[[0.2,0.3]]}],"ref_width":800,"ref_height":1000}}"#,
        )
        .unwrap();
        assert_eq!(comment_req.drawing, None);
        assert_eq!(
            comment_req.page_drawing,
            Some(PageDrawing {
                shapes: vec![DrawShape::Pen {
                    points: vec![(0.2, 0.3)]
                }],
                ref_width: 800.0,
                ref_height: 1000.0,
            })
        );
    }

    #[test]
    fn screen_payload_validate_rejects_blank_question_text() {
        for blank in ["", "   "] {
            let screen = ScreenPayload {
                title: "Blank".to_string(),
                sections: vec![],
                body_html: None,
                questions: vec![Question {
                    id: "q1".to_string(),
                    text: blank.to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                }],
            };
            assert_eq!(
                screen.validate(),
                Err("questions[0].text must not be empty".to_string()),
                "blank question text {blank:?} must be rejected"
            );
        }
    }
}
