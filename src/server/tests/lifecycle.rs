use super::*;

#[tokio::test]
async fn start_local_binds_preferred_port_when_free_and_falls_back_when_occupied() {
    // Reserve a free port, then release it to test preferred binding
    let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred_port = probe.local_addr().unwrap().port();
    drop(probe);

    let session1 = SessionManager::new();
    let mut server1 = start_local(
        session1,
        ServerOptions {
            port: preferred_port,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(server1.addr().port(), preferred_port);

    // Second server requesting the same occupied port falls back to an ephemeral port
    let session2 = SessionManager::new();
    let mut server2 = start_local(
        session2,
        ServerOptions {
            port: preferred_port,
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    assert_ne!(server2.addr().port(), preferred_port);
    assert_ne!(server2.addr().port(), 0);

    // Fallback server is actually reachable
    let mut stream = TcpStream::connect(server2.addr()).await.unwrap();
    stream
        .write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).await.unwrap();
    assert!(String::from_utf8_lossy(&buf).starts_with("HTTP/1.1 200 OK"));

    server2.close_and_wait(CloseReason::AiClosed).await;
    server1.close_and_wait(CloseReason::AiClosed).await;
}

fn lifecycle_event(path: &std::path::Path, event: &str) -> Value {
    std::fs::read_to_string(path)
        .expect("lifecycle log should exist")
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).expect("lifecycle line should be JSON"))
        .find(|value| value["event"] == event)
        .unwrap_or_else(|| panic!("lifecycle event {event} should be recorded"))
}

#[tokio::test]
async fn unexpected_server_exit_is_reported_and_logged() {
    let tmp = ServerTempDir::new("unexpected-exit");
    let log = crate::lifelog::LifecycleLog::new(tmp.path());
    let session = SessionManager::new();
    let session_id = session.session_id().to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    let tx = Arc::new(std::sync::Mutex::new(tx));
    let on_unexpected_exit: UnexpectedExitCallback = Arc::new(move |info| {
        let _ = tx.lock().unwrap().send(info);
    });

    let server = start_local(
        session,
        ServerOptions {
            lifecycle_log: Some(log.clone()),
            on_unexpected_exit: Some(on_unexpected_exit),
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();
    let port = server.addr().port();

    let _ = server.shutdown_tx.send(true);

    let info = tokio::task::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(3)))
        .await
        .unwrap()
        .expect("unexpected exit callback should fire");
    assert_eq!(info.outcome, ServerExitOutcome::Completed);
    assert_eq!(info.port, port);
    assert_eq!(info.session_id, session_id);

    let exited = lifecycle_event(log.path(), "http_exited");
    assert_eq!(exited["expected"], false);
    assert_eq!(exited["outcome"], "completed");
}

#[tokio::test]
async fn intentional_server_close_stays_quiet() {
    let tmp = ServerTempDir::new("intentional-close");
    let log = crate::lifelog::LifecycleLog::new(tmp.path());
    let session = SessionManager::new();
    let (tx, rx) = std::sync::mpsc::channel();
    let tx = Arc::new(std::sync::Mutex::new(tx));
    let on_unexpected_exit: UnexpectedExitCallback = Arc::new(move |info| {
        let _ = tx.lock().unwrap().send(info);
    });

    let mut server = start_local(
        session,
        ServerOptions {
            lifecycle_log: Some(log.clone()),
            on_unexpected_exit: Some(on_unexpected_exit),
            ..ServerOptions::default()
        },
    )
    .await
    .unwrap();

    server.close_and_wait(CloseReason::AiClosed).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        rx.try_recv().is_err(),
        "intentional close must not report an unexpected exit"
    );

    let exited = lifecycle_event(log.path(), "http_exited");
    assert_eq!(exited["expected"], true);
}
