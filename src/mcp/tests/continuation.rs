use super::*;

#[tokio::test]
async fn continuation_present_after_submit_and_user_close_does_not_reopen_until_explicit_reopen() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session1, _) = server.active_session().await.unwrap();
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    // User submits response (wait returns status: "submitted")
    let _sse = session1.register_sse_client();
    session1
        .submit(crate::model::RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: parsed1.turn_id,
            answers: std::collections::BTreeMap::from([("q1".to_string(), "Plan A".into())]),
            note: "Please proceed".to_string(),
        })
        .unwrap();

    // While AI is working, user clicks End button -> POST /api/close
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
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(server.active_session().await.is_none());

    // AI attempts continuation present (session=continue) -> must NOT restart server or reopen browser
    let cont = server
        .present_screen(sample_screen("Follow-up"))
        .await
        .unwrap();
    assert_eq!(cont.is_error, Some(false));
    let closed_resp: PresentClosedResponse =
        serde_json::from_str(&cont.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed_resp.status, SessionStatus::Closed);
    assert_eq!(closed_resp.reason, CloseReason::UserEnded);
    assert!(closed_resp.message.contains("session=new"));
    assert!(server.active_session().await.is_none());
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    // A second continuation attempt without session=latest must still stay closed
    let cont2 = server
        .present_screen(sample_screen("Follow-up 2"))
        .await
        .unwrap();
    let closed_resp2: PresentClosedResponse =
        serde_json::from_str(&cont2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed_resp2.status, SessionStatus::Closed);
    assert_eq!(closed_resp2.reason, CloseReason::UserEnded);
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    // Explicit session=new starts a brand-new server and opens a new tab
    let reopened = server
        .present_screen(
            PresentRequest::from(sample_screen("Explicit Reopen")).with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    assert_eq!(reopened.is_error, Some(false));
    let parsed2: PresentResponse =
        serde_json::from_str(&reopened.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed2.turn_id, 1);
    assert_ne!(parsed2.url, parsed1.url);
    assert_eq!(opened_urls.lock().unwrap().len(), 2);

    // Subsequent normal turn on the reopened session succeeds without session=latest
    let next = server
        .present_screen(sample_screen("Turn 2 on Reopened"))
        .await
        .unwrap();
    let parsed3: PresentResponse =
        serde_json::from_str(&next.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed3.turn_id, 2);
    assert_eq!(parsed3.url, parsed2.url);

    server.shutdown().await;
}

#[tokio::test]
async fn continuation_present_after_submit_and_tab_close_does_not_reopen() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_tab_close_grace(Duration::from_millis(80));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session1, _) = server.active_session().await.unwrap();

    let sse = session1.register_sse_client();
    session1
        .submit(crate::model::RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: parsed1.turn_id,
            answers: std::collections::BTreeMap::new(),
            note: "Done".to_string(),
        })
        .unwrap();

    // While AI is working, user closes the tab and grace elapses
    let sid1 = session1.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?session_id={sid1} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    drop(sse);

    tokio::time::sleep(Duration::from_millis(160)).await;
    assert!(session1.is_closed());
    assert_eq!(session1.close_reason(), Some(CloseReason::TabClosed));

    let cont = server
        .present_screen(sample_screen("Follow-up After Tab Close"))
        .await
        .unwrap();
    let closed_resp: PresentClosedResponse =
        serde_json::from_str(&cont.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed_resp.status, SessionStatus::Closed);
    assert_eq!(closed_resp.reason, CloseReason::TabClosed);
    assert!(server.active_session().await.is_none());
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    server.shutdown().await;
}

#[tokio::test]
async fn continuation_present_immediately_after_close_does_not_reopen_before_on_close() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session1, _) = server.active_session().await.unwrap();

    session1
        .submit(crate::model::RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: parsed1.turn_id,
            answers: std::collections::BTreeMap::new(),
            note: "Submitted".to_string(),
        })
        .unwrap();

    // User clicks End and continuation present runs immediately before on_close settles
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

    let cont = server
        .present_screen(sample_screen("Immediate Follow-up"))
        .await
        .unwrap();
    let closed_resp: PresentClosedResponse =
        serde_json::from_str(&cont.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed_resp.status, SessionStatus::Closed);
    assert_eq!(closed_resp.reason, CloseReason::UserEnded);
    assert!(server.active_session().await.is_none());
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    server.shutdown().await;
}

#[tokio::test]
async fn continuation_present_during_tab_close_grace_returns_closed_if_no_tab_reconnects() {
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
    assert_eq!(opened_urls.lock().unwrap().len(), 1);

    let sse_guard = session.register_sse_client();
    session
        .submit(crate::model::RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: parsed1.turn_id,
            answers: std::collections::BTreeMap::new(),
            note: "Done".to_string(),
        })
        .unwrap();

    // User closes the only tab: pagehide sends /api/tab-closing and SSE disconnects
    let sid = session.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 202"));
    drop(sse_guard);

    // AI immediately presents Turn 2 during the tab-closing grace -> waits for grace
    // and returns Closed instead of reopening the closed tab
    let res2 = server
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    let closed2: PresentClosedResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed2.status, SessionStatus::Closed);
    assert_eq!(closed2.reason, CloseReason::TabClosed);
    assert!(session.is_closed());
    assert!(server.active_session().await.is_none());
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        1,
        "continuation present must not reopen a tab that closed during grace"
    );

    // Explicit session=new starts a new session
    let res3 = server
        .present_screen(
            PresentRequest::from(sample_screen("Explicit Reopen")).with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    let parsed3: PresentResponse =
        serde_json::from_str(&res3.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed3.turn_id, 1);
    assert_eq!(opened_urls.lock().unwrap().len(), 2);

    server.shutdown().await;
}

#[tokio::test]
async fn present_during_tab_close_grace_does_not_reopen_if_tab_reconnects() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_tab_close_grace(Duration::from_millis(200));

    let res1 = server
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let parsed1: PresentResponse =
        serde_json::from_str(&res1.content[0].as_text().unwrap().text).unwrap();
    let port1 = parse_port(&parsed1.url);
    let (session, _) = server.active_session().await.unwrap();

    let sse_guard = session.register_sse_client();

    // Tab reloads: sends /api/tab-closing and disconnects SSE
    let sid = session.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 202"));
    drop(sse_guard);

    // AI presents Turn 2 during reload gap while reloaded tab reconnects shortly after
    let server_for_present = server.clone();
    let present_task = tokio::spawn(async move {
        server_for_present
            .present_screen(sample_screen("Turn 2"))
            .await
    });

    tokio::time::sleep(Duration::from_millis(30)).await;
    let _reloaded_guard = session.register_sse_client();

    let res2 = tokio::time::timeout(Duration::from_secs(2), present_task)
        .await
        .expect("present_screen timed out after tab reconnect")
        .unwrap()
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    let parsed2: PresentResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(parsed2.turn_id, 2);
    assert_eq!(parsed2.url, parsed1.url);

    tokio::time::sleep(Duration::from_millis(220)).await;
    assert!(!session.is_closed());
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        1,
        "reloaded tab already connected; must not open a duplicate tab"
    );

    server.shutdown().await;
}

#[tokio::test]
async fn continuation_present_during_tab_close_grace_returns_closed_even_if_sse_drops_after_present()
 {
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

    let sse_guard = session.register_sse_client();

    // /api/tab-closing arrives before the SSE TCP stream actually closes
    let sid = session.session_id().to_string();
    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/tab-closing?session_id={sid} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 202"));

    // AI presents Turn 2 while SSE is still technically connected, then SSE drops right after
    let server_for_present = server.clone();
    let present_task = tokio::spawn(async move {
        server_for_present
            .present_screen(sample_screen("Turn 2"))
            .await
    });
    tokio::time::sleep(Duration::from_millis(20)).await;
    drop(sse_guard);

    let res2 = tokio::time::timeout(Duration::from_secs(2), present_task)
        .await
        .expect("present_screen timed out waiting for tab close")
        .unwrap()
        .unwrap();
    assert_eq!(res2.is_error, Some(false));
    let closed2: PresentClosedResponse =
        serde_json::from_str(&res2.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(closed2.status, SessionStatus::Closed);
    assert_eq!(closed2.reason, CloseReason::TabClosed);
    assert!(session.is_closed());
    assert_eq!(
        opened_urls.lock().unwrap().len(),
        1,
        "browser must not reopen when tab-closing resolves to TabClosed"
    );

    server.shutdown().await;
}
