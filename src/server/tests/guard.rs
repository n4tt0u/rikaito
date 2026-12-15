use super::*;

#[tokio::test]
async fn guard_rejects_disallowed_hosts_on_reads() {
    let app = build_router(SessionManager::new());

    let evil = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/")
                .header(header::HOST, "evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evil.status(), StatusCode::FORBIDDEN);

    let no_host = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(no_host.status(), StatusCode::FORBIDDEN);

    for host in [
        "127.0.0.1",
        "localhost:5173",
        "w6rzmy7pal.tail566023.ts.net:8443",
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header(header::HOST, host)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK, "host {host}");
    }
}

#[tokio::test]
async fn guard_requires_origin_or_request_header_for_state_changes() {
    let session = SessionManager::new();
    let app = build_router(session.clone());
    let sid = session.session_id().to_string();
    let close_uri = format!("/api/close?session_id={sid}");

    let no_credential = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(&close_uri)
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(no_credential.status(), StatusCode::FORBIDDEN);
    assert_ne!(session.snapshot().status, SessionStatus::Closed);

    let cross_origin = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(&close_uri)
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_origin.status(), StatusCode::FORBIDDEN);
    assert_ne!(session.snapshot().status, SessionStatus::Closed);

    let same_origin = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(&close_uri)
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(same_origin.status(), StatusCode::OK);
    assert_eq!(session.snapshot().status, SessionStatus::Closed);
}

#[tokio::test]
async fn guard_accepts_request_header_on_tab_closing() {
    let session = SessionManager::new();
    let app = build_router(session.clone());
    let sid = session.session_id().to_string();
    let res = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/tab-closing?session_id={sid}"))
                .header(header::HOST, "127.0.0.1")
                .header(
                    crate::guard::REQUEST_HEADER_NAME,
                    crate::guard::REQUEST_HEADER_VALUE,
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::ACCEPTED);
}

#[tokio::test]
async fn guard_lets_origin_less_reads_with_allowed_host_through() {
    let session = SessionManager::new();
    let app = build_router(session.clone());
    let sid = session.session_id().to_string();
    let res = app
        .oneshot(
            Request::builder()
                .uri(format!("/api/wait?turn_id=99&session_id={sid}"))
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    // The guard passes the request; the handler itself reports the
    // unknown turn as a conflict.
    assert_eq!(res.status(), StatusCode::CONFLICT);
}
