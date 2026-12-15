use super::*;

#[tokio::test]
async fn preferred_port_and_no_open_options_work_as_specified() {
    let probe = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred_port = probe.local_addr().unwrap().port();
    drop(probe);

    let opened = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server1 = RikaitoMcp::new(recording_opener(Arc::clone(&opened), Ok(())))
        .with_preferred_port(preferred_port)
        .with_no_open(true);
    let raw1 = server1
        .present_screen(sample_screen("No Open"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_eq!(parse_port(&pres1.url), preferred_port);
    assert!(
        opened.lock().unwrap().is_empty(),
        "no_open=true must skip browser_opener"
    );

    // Second instance with same preferred_port falls back to ephemeral port
    let server2 = RikaitoMcp::new(recording_opener(Arc::clone(&opened), Ok(())))
        .with_preferred_port(preferred_port)
        .with_no_open(true);
    let raw2 = server2
        .present_screen(sample_screen("Fallback Port"))
        .await
        .unwrap();
    let pres2: PresentResponse =
        serde_json::from_str(raw2.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_ne!(parse_port(&pres2.url), preferred_port);
    assert!(opened.lock().unwrap().is_empty());

    server2.shutdown().await;
    server1.shutdown().await;
}

#[tokio::test]
async fn old_wait_url_on_same_fixed_port_cannot_read_new_session_response() {
    use crate::model::RespondRequest;
    use std::collections::BTreeMap;

    let probe = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred_port = probe.local_addr().unwrap().port();
    drop(probe);

    let server = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_preferred_port(preferred_port)
        .with_no_open(true);

    // Session 1 binds preferred_port with turn_id=1
    let raw1 = server
        .present_screen(sample_screen("Session 1"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_eq!(parse_port(&pres1.url), preferred_port);

    // Close session 1 and start session 2 on the exact same preferred_port (also turn_id=1)
    let _ = server.close_session().await.unwrap();
    let raw2 = server
        .present_screen(sample_screen("Session 2"))
        .await
        .unwrap();
    let pres2: PresentResponse =
        serde_json::from_str(raw2.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_eq!(parse_port(&pres2.url), preferred_port);
    assert_eq!(pres2.turn_id, 1);
    assert_ne!(pres1.wait_url, pres2.wait_url);

    // Submit an answer to Session 2
    let (session2, _) = server.active_session().await.unwrap();
    session2
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: 1,
            answers: BTreeMap::from([("q1".to_string(), "Plan B".into())]),
            note: "Session 2 answer".to_string(),
        })
        .unwrap();

    // Stale wait_url from Session 1 MUST fail with 409 session_id mismatch
    let err = crate::wait::wait_for_url(&pres1.wait_url)
        .await
        .expect_err("stale wait_url from session 1 must be rejected");
    assert!(
        err.to_string().contains("409") && err.to_string().contains("session_id mismatch"),
        "unexpected error: {err}"
    );

    // Current wait_url from Session 2 succeeds
    let body = crate::wait::wait_for_url(&pres2.wait_url).await.unwrap();
    assert!(body.contains("Session 2 answer"));

    server.shutdown().await;
}

#[tokio::test]
async fn old_tab_respond_close_and_tab_closing_cannot_affect_new_session_on_same_port() {
    let probe = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred_port = probe.local_addr().unwrap().port();
    drop(probe);

    let server = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_preferred_port(preferred_port)
        .with_tab_close_grace(Duration::from_millis(80))
        .with_no_open(true);

    // Session 1 starts on preferred_port
    let _ = server
        .present_screen(sample_screen("Session 1"))
        .await
        .unwrap();
    let (session1, _) = server.active_session().await.unwrap();
    let old_sid = session1.session_id().to_string();

    // Close session 1 and start session 2 on the exact same preferred_port
    let _ = server.close_session().await.unwrap();
    let _ = server
        .present_screen(sample_screen("Session 2"))
        .await
        .unwrap();
    let (session2, _) = server.active_session().await.unwrap();
    assert_ne!(old_sid, session2.session_id());

    // 1. Stale tab POST /api/respond with old session_id -> 409 Conflict
    let body = serde_json::json!({
        "session_id": old_sid,
        "turn_id": 1,
        "answers": { "q1": "Stale" },
        "note": "from old tab"
    })
    .to_string();
    let mut s1 = TcpStream::connect(("127.0.0.1", preferred_port))
        .await
        .unwrap();
    s1.write_all(
            format!(
                "POST /api/respond HTTP/1.1\r\nHost: 127.0.0.1:{preferred_port}\r\nOrigin: http://127.0.0.1:{preferred_port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut resp1 = Vec::new();
    s1.read_to_end(&mut resp1).await.unwrap();
    assert!(
        String::from_utf8_lossy(&resp1).starts_with("HTTP/1.1 409"),
        "expected 409 for stale respond, got: {}",
        String::from_utf8_lossy(&resp1)
    );
    assert_eq!(session2.snapshot().status, SessionStatus::AwaitingInput);

    // 2. Stale tab POST /api/close with old session_id -> 409 Conflict, session 2 stays open
    let mut s2 = TcpStream::connect(("127.0.0.1", preferred_port))
        .await
        .unwrap();
    s2.write_all(
            format!(
                "POST /api/close?session_id={old_sid} HTTP/1.1\r\nHost: 127.0.0.1:{preferred_port}\r\nOrigin: http://127.0.0.1:{preferred_port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    let mut resp2 = Vec::new();
    s2.read_to_end(&mut resp2).await.unwrap();
    assert!(
        String::from_utf8_lossy(&resp2).starts_with("HTTP/1.1 409"),
        "expected 409 for stale close, got: {}",
        String::from_utf8_lossy(&resp2)
    );
    assert!(!session2.is_closed());

    // 3. Stale tab POST /api/tab-closing with old session_id OR missing session_id -> ignored
    for query in [
        format!("client_id=old-tab&turn_id=1&session_id={old_sid}"),
        "client_id=pre-sse-tab".to_string(),
    ] {
        let mut s3 = TcpStream::connect(("127.0.0.1", preferred_port))
            .await
            .unwrap();
        s3.write_all(
                format!(
                    "POST /api/tab-closing?{query} HTTP/1.1\r\nHost: 127.0.0.1:{preferred_port}\r\nOrigin: http://127.0.0.1:{preferred_port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        let mut resp3 = Vec::new();
        s3.read_to_end(&mut resp3).await.unwrap();
        assert!(String::from_utf8_lossy(&resp3).starts_with("HTTP/1.1 202"));
    }
    tokio::time::sleep(Duration::from_millis(160)).await;
    assert!(
        !session2.is_closed(),
        "stale or session-less tab-closing must not close new session"
    );

    server.shutdown().await;
}
