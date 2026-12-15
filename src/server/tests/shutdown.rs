use super::*;

async fn http_post_empty(addr: SocketAddr, path: &str) -> (u16, String) {
    http_post(addr, path, "").await
}

async fn http_post(addr: SocketAddr, path: &str, body: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    stream.flush().await.unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.unwrap();
    let text = String::from_utf8(raw).unwrap();
    let (headers, body) = text.split_once("\r\n\r\n").unwrap();
    let status: u16 = headers
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse()
        .unwrap();
    (status, body.to_string())
}

#[tokio::test]
async fn post_close_notifies_sse_and_wait_and_stops_http_server() {
    let session = SessionManager::new();
    let mut server = start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let addr = server.addr();
    let screen = sample_screen("Explicit End");
    let turn_id = session.present(screen.clone()).unwrap();

    let mut sse = tokio::time::timeout(Duration::from_secs(3), SseTcpClient::connect(addr))
        .await
        .unwrap();
    // Consume initial awaiting_input snapshot
    let (_ev, data) = tokio::time::timeout(Duration::from_secs(3), sse.read_next_event())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_str::<SessionSnapshot>(&data)
            .unwrap()
            .status,
        SessionStatus::AwaitingInput
    );

    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
        addr.port(),
        session.session_id()
    );
    let wait_task = tokio::spawn(async move { crate::wait::wait_for_url(&wait_url).await });
    tokio::time::sleep(Duration::from_millis(50)).await;

    let (status, body) = http_post_empty(
        addr,
        &format!("/api/close?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 200, "body: {body}");

    // SSE receives Closed snapshot with screen preserved, then ends cleanly
    let (ev, data) = tokio::time::timeout(Duration::from_secs(3), sse.read_next_event())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ev, "state");
    let closed_snap: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert_eq!(closed_snap.status, SessionStatus::Closed);
    assert_eq!(closed_snap.screen, Some(screen));
    let eof = tokio::time::timeout(Duration::from_secs(3), sse.read_next_event())
        .await
        .unwrap();
    assert!(eof.is_none(), "SSE stream should terminate after closed");

    // Waiting client receives WaitResponse::Closed
    let wait_body = tokio::time::timeout(Duration::from_secs(3), wait_task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let parsed: WaitResponse = serde_json::from_str(&wait_body).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Closed {
            turn_id,
            reason: CloseReason::UserEnded,
        }
    );

    // Server shuts down cleanly and releases TCP port
    tokio::time::timeout(Duration::from_secs(3), server.wait_stopped())
        .await
        .expect("HTTP server should shut down after /api/close");
    assert!(
        TcpStream::connect(addr).await.is_err(),
        "TCP port should be closed after shutdown"
    );
}

#[tokio::test]
async fn post_tab_closing_stops_server_after_grace_when_all_sse_disconnect() {
    let session = SessionManager::new();
    let mut server = start_local(
        session.clone(),
        ServerOptions {
            tab_close_grace: Duration::from_millis(120),
            shutdown_timeout: Duration::from_secs(2),
            on_close: None,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    let addr = server.addr();
    let turn_id = session.present(sample_screen("Tab Close")).unwrap();

    let mut sse = SseTcpClient::connect(addr).await;
    let _ = sse.read_next_event().await.unwrap();

    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
        addr.port(),
        session.session_id()
    );
    let wait_task = tokio::spawn(async move { crate::wait::wait_for_url(&wait_url).await });
    tokio::time::sleep(Duration::from_millis(30)).await;

    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    drop(sse);

    let wait_body = tokio::time::timeout(Duration::from_secs(3), wait_task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let parsed: WaitResponse = serde_json::from_str(&wait_body).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Closed {
            turn_id,
            reason: CloseReason::TabClosed,
        }
    );

    tokio::time::timeout(Duration::from_secs(3), server.wait_stopped())
        .await
        .expect("HTTP server should shut down after tab close grace");
    assert!(TcpStream::connect(addr).await.is_err());
}

#[tokio::test]
async fn post_tab_closing_is_cancelled_by_reload_extra_tab_or_new_turn() {
    let session = SessionManager::new();
    let mut server = start_local(
        session.clone(),
        ServerOptions {
            tab_close_grace: Duration::from_millis(120),
            shutdown_timeout: Duration::from_secs(2),
            on_close: None,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    let addr = server.addr();
    let _turn1 = session.present(sample_screen("Reload Test")).unwrap();

    // 1. Reload: tab-closing + SSE disconnect + quick SSE reconnect within grace
    let mut tab1 = SseTcpClient::connect(addr).await;
    let _ = tab1.read_next_event().await.unwrap();
    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    drop(tab1);
    tokio::time::sleep(Duration::from_millis(30)).await;
    let mut tab1_reloaded = SseTcpClient::connect(addr).await;
    let _ = tab1_reloaded.read_next_event().await.unwrap();

    tokio::time::sleep(Duration::from_millis(180)).await;
    assert!(!session.is_closed(), "reload must not close session");

    // 2. Multi-tab: closing one tab while another remains connected must not close
    let mut tab2 = SseTcpClient::connect(addr).await;
    let _ = tab2.read_next_event().await.unwrap();
    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    drop(tab2);

    tokio::time::sleep(Duration::from_millis(180)).await;
    assert!(
        !session.is_closed(),
        "closing one tab with another open must not close session"
    );

    // 3. SSE disconnect WITHOUT /api/tab-closing (e.g. sleeping tab) must not close
    drop(tab1_reloaded);
    tokio::time::sleep(Duration::from_millis(180)).await;
    assert!(
        !session.is_closed(),
        "SSE disconnect without /api/tab-closing must not close session"
    );

    // 4. New turn presented during tab-close grace cancels pending tab close
    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    tokio::time::sleep(Duration::from_millis(30)).await;
    let _turn2 = session.present(sample_screen("New Turn")).unwrap();
    tokio::time::sleep(Duration::from_millis(180)).await;
    assert!(
        !session.is_closed(),
        "new present during grace must cancel tab close"
    );

    server.close_and_wait(CloseReason::AiClosed).await;
}

#[tokio::test]
async fn submitted_wait_survives_close_until_collected() {
    for timing in ["late", "connected", "collected"] {
        let session = SessionManager::new();
        let mut server = start_local(
            session.clone(),
            ServerOptions {
                uncollected_wait_grace: Duration::from_secs(2),
                ..ServerOptions::default()
            },
        )
        .await
        .unwrap();
        let addr = server.addr();
        let turn_id = session.present(sample_screen("Review")).unwrap();
        let sid = session.session_id();
        let url = format!("http://{addr}/api/wait?turn_id={turn_id}&session_id={sid}");
        let wait = crate::wait::wait_for_url(&url);
        tokio::pin!(wait);
        if timing == "connected" {
            assert!(
                tokio::time::timeout(Duration::from_millis(50), &mut wait)
                    .await
                    .is_err()
            );
        }
        let request = serde_json::json!({
            "session_id": sid, "turn_id": turn_id, "answers": {"q1": "B"}, "note": "確認済み"
        });
        assert_eq!(
            http_post(addr, "/api/respond", &request.to_string())
                .await
                .0,
            200
        );
        let close = || async {
            let (status, body) =
                http_post_empty(addr, &format!("/api/close?session_id={sid}")).await;
            assert_eq!(status, 200);
            let closed: SessionSnapshot = serde_json::from_str(&body).unwrap();
            assert_eq!(closed.status, SessionStatus::Closed);
            assert_eq!(closed.response.unwrap().answers[0].answer, "B".into());
        };
        if timing != "collected" {
            close().await;
        }
        if timing == "late" {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let body = tokio::time::timeout(Duration::from_secs(1), wait)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<WaitResponse>(&body).unwrap(),
            WaitResponse::Submitted {
                corrections: vec![],
                turn_id,
                title: "Review".into(),
                answers: vec![AnsweredQuestion {
                    rating: None,
                    id: "q1".into(),
                    text: "Which option?".into(),
                    answer: "B".into()
                }],
                note: "確認済み".into(),
                image_path: None,
                drawings: vec![],
                page_drawing: None,
            }
        );
        if timing == "collected" {
            close().await;
        }
        tokio::time::timeout(Duration::from_secs(1), server.wait_stopped())
            .await
            .expect("stop promptly after collection");
        assert!(TcpStream::connect(addr).await.is_err());
    }
}

#[tokio::test]
async fn post_tab_closing_also_stops_server_when_already_submitted() {
    let session = SessionManager::new();
    let mut server = start_local(
        session.clone(),
        ServerOptions {
            tab_close_grace: Duration::from_millis(100),
            uncollected_wait_grace: Duration::from_millis(500),
            shutdown_timeout: Duration::from_secs(2),
            on_close: None,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    let addr = server.addr();
    let turn_id = session
        .present(sample_screen("Submitted Tab Close"))
        .unwrap();
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: session.session_id().to_string(),
            turn_id,
            answers: BTreeMap::new(),
            note: "Done".to_string(),
        })
        .unwrap();

    let mut sse = SseTcpClient::connect(addr).await;
    let _ = sse.read_next_event().await.unwrap();

    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    drop(sse);

    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(!server.is_finished(), "allow time to collect the answer");
    tokio::time::timeout(Duration::from_secs(3), server.wait_stopped())
        .await
        .expect("HTTP server should stop after tab closes in submitted state");
    assert!(TcpStream::connect(addr).await.is_err());
    assert_eq!(session.close_reason(), Some(CloseReason::TabClosed));
}

#[tokio::test]
async fn post_tab_closing_earlier_timer_does_not_shorten_later_tab_reload_grace() {
    let session = SessionManager::new();
    let mut server = start_local(
        session.clone(),
        ServerOptions {
            tab_close_grace: Duration::from_millis(160),
            shutdown_timeout: Duration::from_secs(2),
            on_close: None,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    let addr = server.addr();
    let _turn1 = session.present(sample_screen("Multi-Tab Grace")).unwrap();

    let mut tab_a = SseTcpClient::connect(addr).await;
    let _ = tab_a.read_next_event().await.unwrap();
    let mut tab_b = SseTcpClient::connect(addr).await;
    let _ = tab_b.read_next_event().await.unwrap();

    // Tab A closes at t=0
    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    drop(tab_a);

    // Wait 110ms (past half of Tab A's 160ms grace), then Tab B starts reloading
    tokio::time::sleep(Duration::from_millis(110)).await;
    let (status, _) = http_post_empty(
        addr,
        &format!("/api/tab-closing?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 202);
    drop(tab_b);

    // Wait 90ms (t=200ms: past Tab A's 160ms grace, but only 90ms into Tab B's 160ms grace)
    tokio::time::sleep(Duration::from_millis(90)).await;
    assert!(
        !session.is_closed(),
        "Tab A's earlier timer must not close the session during Tab B's reload grace"
    );

    // Tab B completes reload within its own 160ms grace
    let mut tab_b_reloaded = SseTcpClient::connect(addr).await;
    let _ = tab_b_reloaded.read_next_event().await.unwrap();

    // Wait past Tab B's grace to confirm the session stays open
    tokio::time::sleep(Duration::from_millis(180)).await;
    assert!(
        !session.is_closed(),
        "session must stay open after Tab B reconnects within its grace"
    );

    drop(tab_b_reloaded);
    server.close_and_wait(CloseReason::AiClosed).await;
}

#[tokio::test]
async fn late_wait_after_post_close_still_receives_closed_json_then_stops_server() {
    let session = SessionManager::new();
    let mut server = start_local(
        session.clone(),
        ServerOptions {
            tab_close_grace: DEFAULT_TAB_CLOSE_GRACE,
            shutdown_timeout: Duration::from_millis(60),
            uncollected_wait_grace: Duration::from_millis(600),
            on_close: None,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    let addr = server.addr();
    let turn_id = session.present(sample_screen("Late Wait Close")).unwrap();

    // User clicks End BEFORE rikaito wait connects
    let (status, body) = http_post_empty(
        addr,
        &format!("/api/close?session_id={}", session.session_id()),
    )
    .await;
    assert_eq!(status, 200, "body: {body}");

    // Simulate CLI startup delay exceeding shutdown_timeout (60ms) but within uncollected_wait_grace (600ms)
    tokio::time::sleep(Duration::from_millis(140)).await;

    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
        addr.port(),
        session.session_id()
    );
    let wait_body =
        tokio::time::timeout(Duration::from_secs(2), crate::wait::wait_for_url(&wait_url))
            .await
            .expect("late wait timed out")
            .expect("late wait should receive Closed JSON instead of connection error");
    let parsed: WaitResponse = serde_json::from_str(&wait_body).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Closed {
            turn_id,
            reason: CloseReason::UserEnded,
        }
    );

    // Once the Closed response is collected, server shuts down promptly
    tokio::time::timeout(Duration::from_millis(400), server.wait_stopped())
        .await
        .expect("server should stop promptly after Closed wait response is collected");
    assert!(TcpStream::connect(addr).await.is_err());
}
