use super::*;

#[tokio::test]
async fn index_links_to_history_only_when_enabled() {
    for enabled in [false, true] {
        let history = enabled.then(|| HistoryStore {
            sessions_root: std::env::temp_dir(),
            ttl_days: 30,
            writer: None,
        });
        let res = build_router_with_history(SessionManager::new(), history)
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header(header::HOST, "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(
            res.headers()[header::CONTENT_TYPE],
            "text/html; charset=utf-8"
        );
        let body = String::from_utf8(read_body_bytes(res).await).unwrap();
        assert!(body.contains("theme-toggle-btn"));
        assert_eq!(body.contains("href=\"/sessions\""), enabled);
    }
}

#[tokio::test]
async fn serves_the_same_embedded_assets_from_live_and_history_routes() {
    let history = HistoryStore {
        sessions_root: std::env::temp_dir(),
        ttl_days: 30,
        writer: None,
    };
    let live = build_router(SessionManager::new());
    let history_only = build_history_router(history.clone(), vec![]);
    let live_with_history = build_router_with_history(SessionManager::new(), Some(history));

    let shared_assets = [
        (
            "/style.css",
            "text/css; charset=utf-8",
            STYLE_CSS.as_bytes(),
        ),
        (
            "/sanitize.js",
            "application/javascript",
            SANITIZE_JS.as_bytes(),
        ),
        (
            "/draw-render.js",
            "application/javascript",
            DRAW_RENDER_JS.as_bytes(),
        ),
        ("/theme.js", "application/javascript", THEME_JS.as_bytes()),
        (
            "/history.js",
            "application/javascript",
            HISTORY_JS.as_bytes(),
        ),
        (
            "/mermaid.js",
            "application/javascript; charset=utf-8",
            MERMAID_JS.as_bytes(),
        ),
        (
            "/vendor/mermaid.min.js",
            "application/javascript; charset=utf-8",
            MERMAID_VENDOR_JS,
        ),
        ("/charts.js", "application/javascript", CHARTS_JS.as_bytes()),
        ("/code.js", "application/javascript", CODE_JS.as_bytes()),
        ("/table.js", "application/javascript", TABLE_JS.as_bytes()),
        ("/tabs.js", "application/javascript", TABS_JS.as_bytes()),
        ("/steps.js", "application/javascript", STEPS_JS.as_bytes()),
    ];
    let live_assets = [
        (
            "/app.js",
            "application/javascript; charset=utf-8",
            APP_JS.as_bytes(),
        ),
        (
            "/export.js",
            "application/javascript; charset=utf-8",
            include_bytes!("../../../web/export.js").as_slice(),
        ),
        (
            "/comments.js",
            "application/javascript",
            include_bytes!("../../../web/comments.js").as_slice(),
        ),
        ("/draw.js", "application/javascript", DRAW_JS.as_bytes()),
    ];
    for (mode, app, can_serve_live_assets) in [
        ("live", live, true),
        ("live with history", live_with_history, true),
        ("history only", history_only, false),
    ] {
        for (is_live_asset, (path, content_type, expected_body)) in shared_assets
            .into_iter()
            .map(|asset| (false, asset))
            .chain(live_assets.into_iter().map(|asset| (true, asset)))
        {
            for method in [Method::GET, Method::HEAD] {
                let res = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method(method.clone())
                            .uri(path)
                            .header(header::HOST, "127.0.0.1")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let case = format!("{mode}: {method} {path}");
                if is_live_asset && !can_serve_live_assets {
                    assert_eq!(res.status(), StatusCode::NOT_FOUND, "{case}");
                    continue;
                }
                assert_eq!(res.status(), StatusCode::OK, "{case}");
                assert_eq!(res.headers()[header::CONTENT_TYPE], content_type, "{case}");
                assert_eq!(
                    read_body_bytes(res).await.as_slice(),
                    if method == Method::GET {
                        expected_body
                    } else {
                        &[]
                    },
                    "{case}"
                );
            }
        }
    }
}

#[test]
fn index_loads_the_interactive_renderers() {
    for path in [
        "/charts.js",
        "/code.js",
        "/draw.js",
        "/table.js",
        "/tabs.js",
        "/steps.js",
    ] {
        assert!(
            INDEX_HTML.contains(&format!("src=\"{path}\"")),
            "index must load {path}"
        );
    }
    assert!(MERMAID_JS.contains("rikaitoMermaid"));
    let vendor_len = MERMAID_VENDOR_JS.len();
    assert!(
        vendor_len > 3_000_000,
        "the vendored Mermaid library should be the full build, got {vendor_len} bytes"
    );
}

#[test]
fn stylesheet_defines_diagram_palette_for_dark_and_light_themes_and_svg_defaults() {
    let dark_start = STYLE_CSS
        .find(":root:not([data-theme=\"light\"]) {")
        .expect("dark theme override must exist");
    let dark_end = STYLE_CSS[dark_start..]
        .find('}')
        .map(|offset| dark_start + offset)
        .expect("dark theme block must close");
    let light_start = STYLE_CSS
        .find(":root {")
        .expect("light theme base block must exist");
    let light_end = STYLE_CSS[light_start..]
        .find('}')
        .map(|offset| light_start + offset)
        .expect("light theme block must close");

    let dark_block = &STYLE_CSS[dark_start..dark_end];
    let light_block = &STYLE_CSS[light_start..light_end];

    for token in [
        "--diagram-bg:",
        "--diagram-surface:",
        "--diagram-border:",
        "--diagram-text:",
        "--diagram-muted:",
        "--diagram-blue:",
        "--diagram-blue-bg:",
        "--diagram-green:",
        "--diagram-green-bg:",
        "--diagram-yellow:",
        "--diagram-yellow-bg:",
        "--diagram-purple:",
        "--diagram-purple-bg:",
        "--diagram-red:",
        "--diagram-red-bg:",
    ] {
        assert!(
            dark_block.contains(token),
            "dark theme block must define {token}"
        );
        assert!(
            light_block.contains(token),
            "light theme block must define {token}"
        );
    }

    assert!(
        STYLE_CSS.contains(".body-content svg:not(svg svg):not([color])"),
        "stylesheet must scope default SVG color to outermost SVG without color attribute"
    );
    assert!(
        STYLE_CSS.contains("color: var(--diagram-text);"),
        "stylesheet must set default SVG text color from --diagram-text"
    );
    assert!(
        STYLE_CSS.contains(".body-content svg:not(svg svg):not([fill])"),
        "stylesheet must scope default SVG fill to outermost SVG without fill attribute"
    );
    assert!(
        !STYLE_CSS.contains(".body-content svg {"),
        "stylesheet must not override SVG root font-family or color attributes unconditionally"
    );
}
