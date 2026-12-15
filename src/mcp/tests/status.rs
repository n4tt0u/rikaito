use super::*;

#[tokio::test]
async fn status_reports_full_lifecycle_and_does_not_reset_activity() {
    use crate::model::{RespondRequest, StatusResponse};
    use std::collections::BTreeMap;

    let opened = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(Arc::clone(&opened), Ok(())));
    let mut activity_rx = server.subscribe_activity();

    // 1. Initial idle state before any present
    let raw = server.status_snapshot().await.unwrap();
    let initial: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!initial.active);
    assert_eq!(initial.status, SessionStatus::Idle);
    assert_eq!(initial.turn_id, 0);
    assert_eq!(initial.title, None);
    assert_eq!(initial.url, None);
    assert_eq!(initial.connected_clients, 0);
    assert_eq!(initial.close_reason, None);
    assert!(
        !activity_rx.has_changed().unwrap(),
        "rikaito_status must not reset activity"
    );

    // 2. After present -> active, awaiting_input, 0 clients initially
    let pres_raw = server
        .present_screen(sample_screen("Status Turn 1"))
        .await
        .unwrap();
    let pres: PresentResponse =
        serde_json::from_str(pres_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(activity_rx.has_changed().unwrap());
    let _ = activity_rx.borrow_and_update();

    let raw = server.status_snapshot().await.unwrap();
    let awaiting: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(awaiting.active);
    assert_eq!(awaiting.status, SessionStatus::AwaitingInput);
    assert_eq!(awaiting.turn_id, 1);
    assert_eq!(awaiting.title.as_deref(), Some("Status Turn 1"));
    assert_eq!(awaiting.url.as_deref(), Some(pres.url.as_str()));
    assert_eq!(awaiting.connected_clients, 0);
    assert_eq!(awaiting.close_reason, None);
    assert!(!activity_rx.has_changed().unwrap());

    // 3. Connect SSE client -> connected_clients = 1
    let (session, _) = server.active_session().await.unwrap();
    let sse_guard = session.register_sse_client_with_id(Some("tab-1".to_string()));
    let raw = server.status_snapshot().await.unwrap();
    let with_tab: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_eq!(with_tab.connected_clients, 1);

    // 4. Submit response -> status stays submitted until next present or close
    let mut answers = BTreeMap::new();
    answers.insert("q1".to_string(), "Plan A".into());
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: 1,
            answers,
            note: "done".to_string(),
        })
        .unwrap();
    assert!(activity_rx.has_changed().unwrap());
    let _ = activity_rx.borrow_and_update();

    let raw = server.status_snapshot().await.unwrap();
    let submitted: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(submitted.active);
    assert_eq!(submitted.status, SessionStatus::Submitted);
    assert_eq!(submitted.turn_id, 1);
    assert_eq!(submitted.title.as_deref(), Some("Status Turn 1"));
    assert_eq!(submitted.connected_clients, 1);
    assert_eq!(submitted.close_reason, None);

    // 5. Browser explicit close -> active false, closed, user_ended, preserves turn_id & title
    drop(sse_guard);
    let port = parse_port(&pres.url);
    let sid = session.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/close?session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp_buf = Vec::new();
    stream.read_to_end(&mut resp_buf).await.unwrap();
    assert!(activity_rx.has_changed().unwrap());
    let _ = activity_rx.borrow_and_update();

    let raw = server.status_snapshot().await.unwrap();
    let user_closed: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!user_closed.active);
    assert_eq!(user_closed.status, SessionStatus::Closed);
    assert_eq!(user_closed.turn_id, 1);
    assert_eq!(user_closed.title.as_deref(), Some("Status Turn 1"));
    assert_eq!(user_closed.url, None);
    assert_eq!(user_closed.connected_clients, 0);
    assert_eq!(user_closed.close_reason, Some(CloseReason::UserEnded));

    // 6. Explicit reopen -> fresh active session
    let _ = server
        .present_screen(
            PresentRequest::from(sample_screen("Reopened")).with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    let _ = activity_rx.borrow_and_update();

    // 7. rikaito_close -> closed with ai_closed
    let _ = server.close_session().await.unwrap();
    let raw = server.status_snapshot().await.unwrap();
    let ai_closed: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!ai_closed.active);
    assert_eq!(ai_closed.status, SessionStatus::Closed);
    assert_eq!(ai_closed.turn_id, 1);
    assert_eq!(ai_closed.title.as_deref(), Some("Reopened"));
    assert_eq!(ai_closed.close_reason, Some(CloseReason::AiClosed));

    // 8. Re-present then shutdown_with_reason(IdleTimeout) -> closed with idle_timeout
    let _ = server
        .present_screen(sample_screen("Before Idle"))
        .await
        .unwrap();
    server.shutdown_with_reason(CloseReason::IdleTimeout).await;
    let raw = server.status_snapshot().await.unwrap();
    let idle_closed: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!idle_closed.active);
    assert_eq!(idle_closed.status, SessionStatus::Closed);
    assert_eq!(idle_closed.turn_id, 1);
    assert_eq!(idle_closed.title.as_deref(), Some("Before Idle"));
    assert_eq!(idle_closed.close_reason, Some(CloseReason::IdleTimeout));
}

#[tokio::test]
async fn slow_close_never_exposes_idle_gap_or_overwrites_newer_closed_summary() {
    use crate::model::StatusResponse;

    let server = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_no_open(true)
        .with_shutdown_timeout(Duration::from_millis(300));

    // Start session 1 and hold an open raw TCP connection so graceful shutdown takes ~300ms
    let raw1 = server
        .present_screen(sample_screen("Old Session"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    let _keep_open = TcpStream::connect(("127.0.0.1", parse_port(&pres1.url)))
        .await
        .unwrap();

    let server_for_close = server.clone();
    let slow_close = tokio::spawn(async move { server_for_close.close_session().await.unwrap() });
    tokio::time::sleep(Duration::from_millis(30)).await;

    // Mid-close, status must already report Closed for "Old Session" (never Idle)
    let mid_raw = server.status_snapshot().await.unwrap();
    let mid: StatusResponse =
        serde_json::from_str(mid_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!mid.active);
    assert_eq!(mid.status, SessionStatus::Closed);
    assert_eq!(mid.title.as_deref(), Some("Old Session"));
    assert_eq!(mid.close_reason, Some(CloseReason::AiClosed));

    // Start and immediately close a newer session while slow_close is still awaiting
    let _ = server
        .present_screen(sample_screen("New Session"))
        .await
        .unwrap();
    let _ = server.close_session().await.unwrap();

    // Wait for the older slow_close to finish
    slow_close.await.unwrap();

    // Status must still reflect "New Session", NOT overwritten by "Old Session"
    let final_raw = server.status_snapshot().await.unwrap();
    let final_status: StatusResponse =
        serde_json::from_str(final_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!final_status.active);
    assert_eq!(final_status.status, SessionStatus::Closed);
    assert_eq!(final_status.title.as_deref(), Some("New Session"));
    assert_eq!(final_status.close_reason, Some(CloseReason::AiClosed));
}

#[tokio::test]
async fn status_snapshot_is_strictly_read_only_on_closed_active_server() {
    use crate::model::StatusResponse;

    let server = RikaitoMcp::new(Arc::new(|_| Ok(()))).with_no_open(true);
    let _ = server
        .present_screen(sample_screen("Read Only Check"))
        .await
        .unwrap();
    let (session, _) = server.active_session().await.unwrap();
    let shutdown_rx = {
        let guard = server.state.lock().await;
        guard.active.as_ref().unwrap().server.subscribe_shutdown()
    };

    // Mark session closed directly (without running on_close yet)
    assert!(session.close(CloseReason::UserEnded));

    // status_snapshot reports closed, yet does NOT remove active or trigger shutdown
    let raw = server.status_snapshot().await.unwrap();
    let st: StatusResponse =
        serde_json::from_str(raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!st.active);
    assert_eq!(st.status, SessionStatus::Closed);
    assert_eq!(st.close_reason, Some(CloseReason::UserEnded));
    assert!(
        !*shutdown_rx.borrow(),
        "rikaito_status must not trigger shutdown"
    );
    assert!(
        server.state.lock().await.active.is_some(),
        "rikaito_status must not mutate server state"
    );

    server.shutdown().await;
}
