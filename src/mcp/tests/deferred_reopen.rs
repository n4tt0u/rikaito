use super::*;

#[tokio::test]
async fn deferred_reopen_from_tab_a_does_not_reopen_after_tab_b_closes_on_new_turn() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_tab_close_grace(Duration::from_millis(120));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session, _) = server.active_session().await.unwrap();

    let tab_a = session.register_sse_client_with_id(Some("tab-a".to_string()));
    let tab_b = session.register_sse_client_with_id(Some("tab-b".to_string()));

    // Tab A's SSE disconnects FIRST, then Tab A's /api/tab-closing arrives while Tab B is open
    let sid = session.session_id().to_string();
    drop(tab_a);
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?client_id=tab-a&session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();

    // Turn 2 is presented and delivered to healthy Tab B
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));

    // After seeing Turn 2, user closes Tab B and its SSE drops BEFORE /api/tab-closing arrives
    tokio::time::sleep(Duration::from_millis(40)).await;
    drop(tab_b);

    // Wait past Tab A's 120ms timer before Tab B's /api/tab-closing even arrives
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        1,
        "Tab A's close must not spawn a deferred reopen when healthy Tab B received Turn 2"
    );

    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?client_id=tab-b&session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();

    // Wait past Tab B's 120ms grace
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        1,
        "browser must not reopen after Tab B closed Turn 2"
    );
    assert!(session.is_closed());
    assert_eq!(session.close_reason(), Some(CloseReason::TabClosed));

    server.shutdown().await;
}

#[tokio::test]
async fn deferred_reopen_failure_wakes_waiter_with_manual_open_guidance() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let attempts_clone = Arc::clone(&attempts);
    let opener: BrowserOpener = Arc::new(move |_| {
        let n = attempts_clone.fetch_add(1, Ordering::SeqCst);
        if n == 0 {
            Ok(())
        } else {
            Err("display unavailable".to_string())
        }
    });
    let server = RikaitoMcp::new(opener).with_reopen_grace(Duration::from_millis(100));

    server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let (session, _) = server.active_session().await.unwrap();

    drop(session.register_sse_client());
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    let parsed2: PresentResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();

    let wait_url = parsed2.wait_url.clone();
    let err = tokio::time::timeout(Duration::from_secs(2), crate::wait::wait_for_url(&wait_url))
        .await
        .expect("wait_for_url should wake when deferred browser reopen fails")
        .expect_err("deferred browser reopen failure must return error to waiter");
    let msg = err.to_string();
    assert!(
        msg.contains("display unavailable"),
        "unexpected error: {msg}"
    );
    assert!(
        msg.contains(&parsed2.url),
        "error should include manual URL: {msg}"
    );
    assert!(
        msg.contains("rikaito_present"),
        "error should include retry guidance: {msg}"
    );

    server.shutdown().await;
}

#[tokio::test]
async fn present_respects_user_close_during_browser_open() {
    let session_to_close: Arc<std::sync::Mutex<Option<SessionManager>>> =
        Arc::new(std::sync::Mutex::new(None));
    let close_target = Arc::clone(&session_to_close);
    let opener: BrowserOpener = Arc::new(move |_| {
        if let Some(session) = close_target.lock().unwrap().take() {
            session.close(CloseReason::UserEnded);
        }
        Ok(())
    });

    let server = RikaitoMcp::new(opener).with_reopen_grace(Duration::ZERO);
    server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let (session1, _) = server.active_session().await.unwrap();

    // Arm the opener to close session1 right after present_with_sse during Turn 2's open
    *session_to_close.lock().unwrap() = Some(session1.clone());

    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    let closed2: PresentClosedResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed2.status, SessionStatus::Closed);
    assert_eq!(closed2.reason, CloseReason::UserEnded);
    assert!(server.active_session().await.is_none());

    server.shutdown().await;
}

#[tokio::test]
async fn late_tab_closing_from_previous_turn_does_not_close_or_block_reopen_for_new_turn() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_reopen_grace(Duration::from_millis(120))
        .with_tab_close_grace(Duration::from_millis(80));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session, _) = server.active_session().await.unwrap();

    let tab1 = session.register_sse_client_with_id(Some("tab-1".to_string()));
    session
        .submit(crate::model::RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: parsed1.turn_id,
            answers: std::collections::BTreeMap::new(),
            note: "Answered".to_string(),
        })
        .unwrap();

    // 1. Last tab's SSE disconnects first
    drop(tab1);

    // 2. AI presents Turn 2 before Turn 1's /api/tab-closing arrives
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));

    // 3. Stale /api/tab-closing from Turn 1 arrives late
    let sid = session.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?client_id=tab-1&turn_id=1&session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 202"));

    // Wait past both tab_close_grace (80ms) and reopen_grace (120ms)
    tokio::time::sleep(Duration::from_millis(220)).await;
    assert!(
        !session.is_closed(),
        "stale Turn 1 /api/tab-closing must not close Turn 2"
    );
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        2,
        "deferred reopen for Turn 2 must still open the browser"
    );

    server.shutdown().await;
}

#[tokio::test]
async fn present_before_last_tab_close_signals_reopens_when_stale_tab_closing_arrives() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_tab_close_grace(Duration::from_millis(100));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session, _) = server.active_session().await.unwrap();

    let tab1 = session.register_sse_client_with_id(Some("tab-1".to_string()));
    session
        .submit(crate::model::RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: parsed1.turn_id,
            answers: std::collections::BTreeMap::new(),
            note: "Answered".to_string(),
        })
        .unwrap();

    // 1. AI presents Turn 2 while tab-1's SSE is still connected and /api/tab-closing hasn't arrived yet
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    // 2. Stale Turn 1 /api/tab-closing arrives, then tab-1's SSE drops (P -> C -> D)
    let sid = session.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?client_id=tab-1&turn_id=1&session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 202"));
    drop(tab1);

    // Wait past tab_close_grace -> Turn 2 must stay open and browser must reopen
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!session.is_closed());
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        2,
        "stale Turn 1 /api/tab-closing on the last tab must trigger deferred reopen for Turn 2"
    );

    server.shutdown().await;
}
