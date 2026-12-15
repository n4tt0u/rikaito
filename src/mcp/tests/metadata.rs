use super::*;

#[test]
fn registers_present_close_and_status_tools_with_lifecycle_instructions() {
    let tools = RikaitoMcp::tool_router().list_all();
    assert_eq!(tools.len(), 8);
    assert!(tools.iter().any(|t| t.name == "rikaito_update_section"));
    assert!(tools.iter().any(|t| t.name == "rikaito_progress"));
    assert!(tools.iter().any(|t| t.name == "rikaito_get_rules"));
    assert!(tools.iter().any(|t| t.name == "rikaito_update_rules"));

    let present_tool = tools
        .iter()
        .find(|t| t.name == "rikaito_present")
        .expect("rikaito_present tool should be registered");
    let props = present_tool
        .input_schema
        .get("properties")
        .and_then(|v| v.as_object())
        .expect("input_schema should contain properties");
    assert!(props.contains_key("title"));
    assert!(props.contains_key("body_html"));
    assert!(props.contains_key("questions"));
    assert!(props.contains_key("session"));

    let present_desc = present_tool
        .description
        .as_deref()
        .expect("rikaito_present description should be present");
    assert!(present_desc.contains("rikaito_get_rules"));
    assert!(present_desc.contains("rikaito_update_rules"));
    assert!(present_desc.contains("submitted"));
    assert!(present_desc.contains("rikaito_present"));
    assert!(present_desc.contains("closed"));
    assert!(present_desc.contains("idle_timeout"));
    assert!(present_desc.contains("session=latest"));
    assert!(present_desc.contains("rikaito_close"));
    assert!(present_desc.contains("chat history"));
    assert!(present_desc.contains("raw HTML/SVG"));
    assert!(present_desc.contains("question text, answers, and note"));
    assert!(present_desc.contains("summary"));

    let close_tool = tools
        .iter()
        .find(|t| t.name == "rikaito_close")
        .expect("rikaito_close tool should be registered");
    let close_desc = close_tool
        .description
        .as_deref()
        .expect("rikaito_close description should be present");
    assert!(!close_desc.is_empty());
    assert!(close_desc.contains("explicitly"));

    let status_tool = tools
        .iter()
        .find(|t| t.name == "rikaito_status")
        .expect("rikaito_status tool should be registered");
    let status_desc = status_tool
        .description
        .as_deref()
        .expect("rikaito_status description should be present");
    assert!(status_desc.contains("troubleshooting"));
    assert!(status_desc.contains("do not call routinely"));
    assert!(status_desc.contains("idle timeout"));

    let server = RikaitoMcp::new(Arc::new(|_| Ok(())));
    let info = server.get_info();
    assert!(info.capabilities.tools.is_some());
    assert_eq!(info.server_info.name, "rikaito");
    let instructions = info
        .instructions
        .as_deref()
        .expect("instructions should be present");
    assert!(instructions.contains("background"));
    assert!(instructions.contains("wait_executable"));
    assert!(instructions.contains("rikaito_present"));
    assert!(instructions.contains("rikaito_close"));
    assert!(instructions.contains("submitted"));
    assert!(instructions.contains("do not move the reply back to chat"));
    assert!(instructions.contains("closed"));
    assert!(instructions.contains("idle_timeout"));
    assert!(instructions.contains("session=latest"));
    assert!(instructions.contains("chat log"));
    assert!(instructions.contains("raw HTML/SVG"));
    assert!(instructions.contains("question text, answers, and note"));
    assert!(instructions.contains("brief summary"));
}

#[test]
fn wait_guidance_is_available_in_both_present_and_initialize_metadata() {
    let tools = RikaitoMcp::tool_router().list_all();
    let description = tools
        .iter()
        .find(|tool| tool.name == "rikaito_present")
        .and_then(|tool| tool.description.as_deref())
        .unwrap();
    let initialize = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .get_info()
        .instructions
        .unwrap();

    for (surface, text) in [
        ("tools/list", description),
        ("initialize", initialize.as_str()),
    ] {
        for guidance in [
            "both wait_executable and wait_args",
            "even when isError is false",
            "on the MCP server's machine",
            "each wait_args element as a separate argument",
            "the whole URL (including &)",
            "quote the executable path and each argument separately",
            "rather than claiming to wait",
            "Exit 0",
            "For a nonzero exit, read stderr",
            "rikaito_status at most once",
            "current session and turn",
            "do not retry a stale wait or reopen automatically",
            "If the user's request is complete",
            "Do not present or wait again merely to acknowledge",
            "A request to report a result in chat is not an instruction to close rikaito",
            "On an explicit request to check a correction, rerun the same wait",
        ] {
            assert!(
                text.contains(guidance),
                "{surface} should explain {guidance}"
            );
        }
        assert!(!text.contains("After each successful rikaito_present"));
    }
}

fn body_html_description() -> String {
    let present = RikaitoMcp::tool_router()
        .list_all()
        .into_iter()
        .find(|tool| tool.name == "rikaito_present")
        .unwrap();
    present.input_schema["properties"]["body_html"]["description"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn mcp_metadata_documents_embedded_images() {
    let text = body_html_description();
    assert!(
        text.contains("data:image/png"),
        "image guidance should document the data URI form: {text}"
    );
    assert!(text.contains("rejects SVG data URIs"));
}

#[test]
fn mcp_metadata_documents_charts() {
    let text = body_html_description();
    assert!(
        text.contains("<pre class=\"chart\">"),
        "chart guidance should document the block form: {text}"
    );
    for token in [
        "`bar`",
        "`line`",
        "`area`",
        "`pie`",
        "`scatter`",
        "\"donut\": true",
        "\"points\"",
        "\\u003c",
        "48 labels",
        "5 series",
        "400 points",
    ] {
        assert!(
            text.contains(token),
            "chart guidance should document {token}: {text}"
        );
    }
    assert!(
        text.contains("invalid stays visible as its source text"),
        "chart guidance should document the invalid-JSON fallback: {text}"
    );
}

#[test]
fn mcp_metadata_documents_mermaid_diagrams() {
    let text = body_html_description();
    assert!(
        text.contains("Mermaid"),
        "diagram guidance should name Mermaid: {text}"
    );
    assert!(
        text.contains("<pre class=\"mermaid\">"),
        "diagram guidance should document the Mermaid block form: {text}"
    );
}

#[test]
fn mcp_metadata_documents_mermaid_quadrant_quoting() {
    let text = body_html_description();
    assert!(
        text.contains("In quadrantChart, wrap Japanese (non-ASCII) labels in double quotes"),
        "diagram guidance should document the quadrantChart quoting rule: {text}"
    );
}

#[test]
fn mcp_metadata_documents_code_highlighting_and_diffs() {
    let text = body_html_description();
    for token in [
        "<pre><code class=\"language-",
        "syntax-highlighted",
        "aliases: rs, js, ts, py, sh, shell, xml",
        "rust",
        "javascript",
        "typescript",
        "python",
        "json",
        "bash",
        "html",
        "css",
        "<pre class=\"diff\">",
        "unified diff",
        "text comments work inside code blocks",
    ] {
        assert!(
            text.contains(token),
            "code guidance should document {token}: {text}"
        );
    }
}

#[test]
fn mcp_metadata_documents_inline_figures_and_drawing_tools() {
    let text = body_html_description();
    for token in [
        "freehand pen, a rectangle, or a straight line",
        "`page_drawing`",
        "`shapes`",
        "`pen`",
        "`rect`",
        "`line`",
        "[x, y]",
        "0..1",
        "no color choice",
        "stored `drawing` comment threads",
    ] {
        assert!(
            text.contains(token),
            "drawing guidance should document {token}: {text}"
        );
    }
}

#[test]
fn mcp_metadata_documents_no_figure_zoom_and_page_drawing_model() {
    let text = body_html_description();
    for token in [
        "inline in the body as-is",
        "without tap-to-zoom or a figure-specific editor",
        "whole-page drawing mode",
        "`page_drawing`",
    ] {
        assert!(
            text.contains(token),
            "figure interaction guidance should document {token}: {text}"
        );
    }
    let lower = text.to_ascii_lowercase();
    for obsolete in [
        "open it enlarged",
        "enter edit mode",
        "leave edit mode or close the enlarged view",
        "use figure `drawings` to point at",
        "zoomed and drawn on",
        "clicking an image opens it enlarged",
        "pencil",
        "lightbox",
        "pin tool",
    ] {
        assert!(
            !lower.contains(obsolete),
            "figure interaction guidance must not keep obsolete wording ({obsolete}): {text}"
        );
    }
}

#[test]
fn mcp_metadata_documents_table_enhancements() {
    let text = body_html_description();
    for token in [
        "<table class=\"sortable\">",
        "<thead>",
        "cell-good",
        "cell-warn",
        "cell-bad",
        "cell-accent",
        "<span class=\"spark\">",
        "spark-bar",
        "2 to 64",
        "display-only",
    ] {
        assert!(
            text.contains(token),
            "table guidance should document {token}: {text}"
        );
    }
}

#[test]
fn mcp_metadata_documents_columns() {
    let text = body_html_description();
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
            text.contains(token),
            "columns guidance should document {token}: {text}"
        );
    }
}

#[test]
fn mcp_metadata_documents_tabs_and_steps() {
    let text = body_html_description();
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
            text.contains(token),
            "tabs and steps guidance should document {token}: {text}"
        );
    }
}

#[test]
fn mcp_metadata_documents_free_zones() {
    let text = body_html_description();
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
            text.contains(token),
            "free zone guidance should document {token}: {text}"
        );
    }
    assert!(
        !text.contains("excluded from figure ordinals"),
        "free zone guidance must not claim free-zone figures are excluded: {text}"
    );
    assert!(
        !text.to_ascii_lowercase().contains("pin tool"),
        "free zone guidance must not mention obsolete pin wording: {text}"
    );
}

#[test]
fn mcp_metadata_documents_page_drawings() {
    let text = body_html_description();
    let tools = RikaitoMcp::tool_router().list_all();
    let reply_tool = tools
        .iter()
        .find(|t| t.name == "rikaito_reply")
        .expect("rikaito_reply tool should be registered");
    let reply_desc = reply_tool
        .description
        .as_deref()
        .expect("rikaito_reply description should be present");
    for token in [
        "`page_drawing`",
        "`#body-content`",
        "`ref_width`",
        "`ref_height`",
        "metadata",
        "reflow",
        "20,000",
        "mutually exclusive",
        "`thread.page_drawing`",
        "`shapes`",
        "start=0, end=0",
    ] {
        assert!(
            text.contains(token),
            "page drawing guidance should document {token}: {text}"
        );
    }
    for token in [
        "thread.page_drawing",
        "page_drawing",
        "ref_width",
        "ref_height",
        "shapes",
    ] {
        assert!(
            reply_desc.contains(token),
            "rikaito_reply description should document {token}: {reply_desc}"
        );
    }
}

#[test]
fn mcp_metadata_documents_session_persistence_resumption_and_history() {
    let tools = RikaitoMcp::tool_router().list_all();

    let present_desc = tools
        .iter()
        .find(|t| t.name == "rikaito_present")
        .and_then(|t| t.description.as_deref())
        .expect("rikaito_present description should be present");
    for token in [
        "session_id (always included)",
        "resumed (always included)",
        "data_dir",
        "automatically saved",
        "closes the browser tab",
        "resumable",
        "session=continue",
        "across process restarts",
        "without auto-restoring from disk",
        "session=latest",
        "new `session_id`",
        "`resumed`: true",
    ] {
        assert!(
            present_desc.contains(token),
            "rikaito_present description should document {token}: {present_desc}"
        );
    }

    let status_desc = tools
        .iter()
        .find(|t| t.name == "rikaito_status")
        .and_then(|t| t.description.as_deref())
        .expect("rikaito_status description should be present");
    for token in [
        "optional `session_id`",
        "`resumable`",
        "no HTTP server is currently active",
        "saved record on disk",
        "session=latest",
    ] {
        assert!(
            status_desc.contains(token),
            "rikaito_status description should document {token}: {status_desc}"
        );
    }

    let close_desc = tools
        .iter()
        .find(|t| t.name == "rikaito_close")
        .and_then(|t| t.description.as_deref())
        .expect("rikaito_close description should be present");
    for token in ["saved on disk", "data_dir", "session=latest"] {
        assert!(
            close_desc.contains(token),
            "rikaito_close description should document {token}: {close_desc}"
        );
    }

    let instructions = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .get_info()
        .instructions
        .expect("instructions should be present");
    for token in [
        "session_id (always included)",
        "resumed (always included)",
        "data_dir",
        "30 days",
        "never auto-restored",
        "across process restarts",
        "session=latest",
        "`resumed`: true",
        "resumable",
        "/sessions",
        "serve-history",
        "no share links or share tokens",
    ] {
        assert!(
            instructions.contains(token),
            "instructions should document {token}: {instructions}"
        );
    }
}
