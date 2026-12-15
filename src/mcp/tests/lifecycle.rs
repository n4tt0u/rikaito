use super::*;
use crate::server::{ServerExitInfo, ServerExitOutcome, ServerOptions};

#[tokio::test]
async fn does_not_start_http_server_until_valid_present() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    assert!(server.active_session().await.is_none());

    let empty_screen = ScreenPayload {
        title: "Bad".to_string(),
        sections: vec![],
        body_html: None,
        questions: vec![Question {
            id: " ".to_string(),
            text: "Empty id".to_string(),
            multiple: false,
            ranking: false,
            matrix: None,
            rating: None,
            number: None,
            options: None,
        }],
    };
    let err = server.present_screen(empty_screen).await.unwrap_err();
    assert!(err.message.contains("empty"));
    assert!(server.active_session().await.is_none());
    assert!(opened_urls.lock().unwrap().is_empty());

    let dup_screen = ScreenPayload {
        title: "Dup".to_string(),
        sections: vec![],
        body_html: None,
        questions: vec![
            Question {
                id: "q1".to_string(),
                text: "One".to_string(),
                multiple: false,
                ranking: false,
                matrix: None,
                rating: None,
                number: None,
                options: None,
            },
            Question {
                id: "q1".to_string(),
                text: "Two".to_string(),
                multiple: false,
                ranking: false,
                matrix: None,
                rating: None,
                number: None,
                options: None,
            },
        ],
    };
    let err = server.present_screen(dup_screen).await.unwrap_err();
    assert!(err.message.contains("duplicate"));
    assert!(server.active_session().await.is_none());
    assert!(opened_urls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn unexpected_server_exit_closes_session_with_server_died() {
    let server = RikaitoMcp::new(Arc::new(|_| Ok(()))).with_exit_on_server_death(false);
    server
        .present_screen(sample_screen("Server Death"))
        .await
        .unwrap();
    let (server_id, session) = {
        let guard = server.state.lock().await;
        let active = guard.active.as_ref().expect("server should be active");
        (active.id, active.server.session().clone())
    };

    server
        .handle_unexpected_server_exit(
            server_id,
            ServerExitInfo {
                port: 0,
                session_id: session.session_id().to_string(),
                outcome: ServerExitOutcome::Panic("boom".to_string()),
            },
        )
        .await;

    assert!(session.is_closed());
    assert_eq!(session.close_reason(), Some(CloseReason::ServerDied));
}

#[tokio::test]
async fn take_closed_active_marks_finished_server_with_open_session_as_server_died() {
    let session = SessionManager::new();
    let server = crate::server::start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    server.trigger_shutdown();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !server.is_finished() {
        assert!(Instant::now() < deadline, "server task did not finish");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let mut state = McpServerState {
        active: Some(ActiveServer {
            id: 7,
            server,
            last_browser_open: None,
        }),
        closed_by_browser: None,
        last_closed: None,
    };

    state.take_closed_active(false);

    assert!(session.is_closed());
    assert_eq!(session.close_reason(), Some(CloseReason::ServerDied));
    let summary = state
        .last_closed
        .as_ref()
        .expect("closed summary should be recorded");
    assert_eq!(summary.reason, CloseReason::ServerDied);
}

#[tokio::test]
async fn present_starts_server_on_demand_and_reuses_same_url_across_turns() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_executable("/bin/rikaito".to_string());

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    assert_eq!(res1.is_error, Some(false));
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed1.turn_id, 1);
    assert!(parsed1.url.starts_with("http://127.0.0.1:"));
    let (session, _) = server.active_session().await.unwrap();
    assert_eq!(
        parsed1.wait_url,
        format!(
            "{}api/wait?turn_id=1&session_id={}",
            parsed1.url,
            session.session_id()
        )
    );
    assert_eq!(parsed1.wait_executable, "/bin/rikaito");
    assert_eq!(
        parsed1.wait_args,
        vec!["wait".to_string(), parsed1.wait_url.clone()]
    );
    assert_eq!(*opened_urls.lock().unwrap(), vec![parsed1.url.clone()]);

    // Server is actually listening on the returned port
    let port = parse_port(&parsed1.url);
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_ok());

    // Turn 2 reuses the same server and does NOT reopen browser
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    let parsed2: PresentResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed2.turn_id, 2);
    assert_eq!(parsed2.url, parsed1.url);
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    server.shutdown().await;
}

#[tokio::test]
async fn browser_open_failure_returns_url_error_resets_turn_and_retries_next_call() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let attempts_clone = Arc::clone(&attempts);
    let opener: BrowserOpener = Arc::new(move |_| {
        let n = attempts_clone.fetch_add(1, Ordering::SeqCst);
        if n == 0 {
            Err("no browser available".to_string())
        } else {
            Ok(())
        }
    });

    let server = RikaitoMcp::new(opener);

    let first = server
        .present_screen(sample_screen("Attempt 1"))
        .await
        .unwrap();
    assert_eq!(first.is_error, Some(true));
    let (session, url) = server.active_session().await.unwrap();
    let err_text = &first.content[0].as_text().unwrap().text;
    assert!(err_text.contains(&url));
    assert!(err_text.contains("no browser available"));
    assert_eq!(session.snapshot().status, SessionStatus::Idle);
    assert_eq!(session.snapshot().screen, None);
    assert_eq!(attempts.load(Ordering::SeqCst), 1);

    let second = server
        .present_screen(sample_screen("Attempt 2"))
        .await
        .unwrap();
    assert_eq!(second.is_error, Some(false));
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
    assert_eq!(session.snapshot().status, SessionStatus::AwaitingInput);

    let third = server
        .present_screen(sample_screen("Attempt 3"))
        .await
        .unwrap();
    assert_eq!(third.is_error, Some(false));
    assert_eq!(attempts.load(Ordering::SeqCst), 2);

    server.shutdown().await;
}

#[tokio::test]
async fn browser_reopens_after_tab_closes_past_grace_period() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_reopen_grace(Duration::ZERO);

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    assert_eq!(res1.is_error, Some(false));
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    let (session, _) = server.active_session().await.unwrap();
    let sse_guard = session.register_sse_client();
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    drop(sse_guard);
    let res3 = server
        .present_screen(sample_screen("Turn 3"))
        .await
        .unwrap();
    assert_eq!(res3.is_error, Some(false));
    assert_eq!(opened_urls.lock().unwrap().len(), 2);

    server.shutdown().await;
}

#[tokio::test]
async fn browser_does_not_reopen_during_brief_reload_gap() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    assert_eq!(res1.is_error, Some(false));
    let (session, _) = server.active_session().await.unwrap();

    let sse_guard = session.register_sse_client();
    drop(sse_guard);

    let res2 = server
        .present_screen(sample_screen("During Reload"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    server.shutdown().await;
}

#[tokio::test]
async fn rikaito_close_stops_server_is_idempotent_and_present_restarts_on_new_port() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    // Close before ever starting -> idempotent success with was_active: false
    let idle_close = server.close_session().await.unwrap();
    assert_eq!(idle_close.is_error, Some(false));
    let idle_parsed: CloseResponse =
        serde_json::from_str(&idle_close.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(
        idle_parsed,
        CloseResponse {
            closed: true,
            was_active: false,
        }
    );

    // Start via present
    let res1 = server
        .present_screen(sample_screen("Session 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session1, _) = server.active_session().await.unwrap();

    // Close stops server and marks session Closed
    let close1 = server.close_session().await.unwrap();
    assert_eq!(close1.is_error, Some(false));
    let close1_parsed: CloseResponse =
        serde_json::from_str(&close1.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(
        close1_parsed,
        CloseResponse {
            closed: true,
            was_active: true,
        }
    );
    assert!(session1.is_closed());
    assert_eq!(session1.close_reason(), Some(CloseReason::AiClosed));
    assert!(server.active_session().await.is_none());
    assert!(
        TcpStream::connect(("127.0.0.1", port1)).await.is_err(),
        "old port must be released after rikaito_close"
    );

    // Second close is idempotent
    let close2 = server.close_session().await.unwrap();
    let close2_parsed: CloseResponse =
        serde_json::from_str(&close2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(
        close2_parsed,
        CloseResponse {
            closed: true,
            was_active: false,
        }
    );

    // Next present restarts HTTP server on a fresh session and opens browser again
    let res2 = server
        .present_screen(sample_screen("Session 2"))
        .await
        .unwrap();
    let parsed2: PresentResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed2.turn_id, 1);
    assert_eq!(opened_urls.lock().unwrap().len(), 2);
    let port2 = parse_port(&parsed2.url);
    assert!(TcpStream::connect(("127.0.0.1", port2)).await.is_ok());

    server.shutdown().await;
}

#[tokio::test]
async fn present_restarts_server_after_browser_explicit_close() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    let res1 = server
        .present_screen(sample_screen("Before Close"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);

    // Browser clicks End button -> POST /api/close
    let (session1, _) = server.active_session().await.unwrap();
    let sid1 = session1.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/close?session_id={sid1} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200"));

    // Allow async cleanup to settle
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(server.active_session().await.is_none());

    // Normal present without session=latest returns closed instead of restarting
    let blocked = server
        .present_screen(sample_screen("Accidental Continuation"))
        .await
        .unwrap();
    let blocked_parsed: PresentClosedResponse =
        serde_json::from_str(&blocked.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(blocked_parsed.status, SessionStatus::Closed);
    assert_eq!(blocked_parsed.reason, CloseReason::UserEnded);
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    // Calling rikaito_close after browser already closed (was_active: false) must preserve the guard
    let close_after = server.close_session().await.unwrap();
    let close_parsed: CloseResponse =
        serde_json::from_str(&close_after.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(
        close_parsed,
        CloseResponse {
            closed: true,
            was_active: false,
        }
    );
    let blocked_after_close = server
        .present_screen(sample_screen("Still Blocked Without Reopen"))
        .await
        .unwrap();
    let blocked_after_parsed: PresentClosedResponse =
        serde_json::from_str(&blocked_after_close.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(blocked_after_parsed.status, SessionStatus::Closed);
    assert_eq!(blocked_after_parsed.reason, CloseReason::UserEnded);
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    // Explicit session=new starts a new server and opens a new tab
    let res2 = server
        .present_screen(
            PresentRequest::from(sample_screen("After Browser Close"))
                .with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    let parsed2: PresentResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed2.turn_id, 1);
    assert_eq!(opened_urls.lock().unwrap().len(), 2);

    server.shutdown().await;
}

#[tokio::test]
async fn present_restarts_server_when_session_closes_before_slot_cleared() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    let res1 = server
        .present_screen(sample_screen("Session 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session1, _) = server.active_session().await.unwrap();

    // Browser clicks End right before a new present_screen runs (before on_close clears slot)
    let sid1 = session1.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/close?session_id={sid1} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200"));

    // Immediately call explicit reopen present_screen without waiting for on_close to run
    let res2 = server
        .present_screen(
            PresentRequest::from(sample_screen("Session 2")).with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    let parsed2: PresentResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();

    assert_eq!(parsed2.turn_id, 1);
    assert_ne!(parsed2.url, parsed1.url);
    assert_eq!(opened_urls.lock().unwrap().len(), 2);
    assert!(session1.is_closed());
    assert_eq!(session1.snapshot().turn_id, 1);

    // Old turn's wait_url must still deliver Closed JSON during uncollected_wait_grace
    tokio::time::sleep(Duration::from_millis(80)).await;
    let wait1_body = tokio::time::timeout(
        Duration::from_secs(2),
        crate::wait::wait_for_url(&parsed1.wait_url),
    )
    .await
    .expect("old turn wait_url timed out")
    .expect("old turn wait_url must still return Closed JSON despite concurrent present");
    let parsed_wait1: crate::model::WaitResponse = serde_json::from_str(&wait1_body).unwrap();
    assert_eq!(
        parsed_wait1,
        crate::model::WaitResponse::Closed {
            turn_id: 1,
            reason: CloseReason::UserEnded,
        }
    );

    // After old Closed result is collected, old server stops while new server stays up
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(TcpStream::connect(("127.0.0.1", port1)).await.is_err());
    let port2 = parse_port(&parsed2.url);
    assert!(TcpStream::connect(("127.0.0.1", port2)).await.is_ok());

    server.shutdown().await;
}
