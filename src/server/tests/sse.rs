use super::*;

#[tokio::test]
async fn sse_identifies_the_persisted_record_for_live_history() {
    let tmp = ServerTempDir::new("sse-history");
    let writer = StoreWriter::new(tmp.path().join("sessions"));
    let session = SessionManager::with_store(None, writer);
    let server = start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let mut client = SseTcpClient::connect(server.addr()).await;
    let (_, data) = client.read_next_event().await.unwrap();
    let state: serde_json::Value = serde_json::from_str(&data).unwrap();
    assert_eq!(state["record_id"], session.record_id().unwrap());
}

#[tokio::test]
async fn sse_over_real_tcp_sends_initial_snapshot_and_live_updates() {
    let session = SessionManager::new();
    let mut server = start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let addr = server.addr();

    let mut client = tokio::time::timeout(Duration::from_secs(3), SseTcpClient::connect(addr))
        .await
        .expect("timed out connecting to SSE");

    let (event, data) = tokio::time::timeout(Duration::from_secs(3), client.read_next_event())
        .await
        .expect("timed out reading initial SSE event")
        .unwrap();
    assert_eq!(event, "state");
    let snap0: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert_eq!(snap0.status, SessionStatus::Idle);
    assert_eq!(snap0.turn_id, 0);

    let screen = sample_screen("Live Turn");
    let turn_id = session.present(screen.clone()).unwrap();
    let (event, data) = tokio::time::timeout(Duration::from_secs(3), client.read_next_event())
        .await
        .expect("timed out reading present SSE event")
        .unwrap();
    assert_eq!(event, "state");
    let snap1: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert_eq!(snap1.status, SessionStatus::AwaitingInput);
    assert_eq!(snap1.turn_id, turn_id);
    assert_eq!(snap1.screen, Some(screen.clone()));
    assert!(snap1.response.is_none());

    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: session.session_id().to_string(),
            turn_id,
            answers: BTreeMap::from([("q1".into(), "A".into())]),
            note: "Done".to_string(),
        })
        .unwrap();
    let (event, data) = tokio::time::timeout(Duration::from_secs(3), client.read_next_event())
        .await
        .expect("timed out reading submit SSE event")
        .unwrap();
    assert_eq!(event, "state");
    let snap2: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert_eq!(snap2.status, SessionStatus::Submitted);
    assert_eq!(snap2.turn_id, turn_id);
    assert_eq!(snap2.screen, Some(screen));
    let accepted = snap2.response.as_ref().unwrap();
    assert_eq!(accepted.answers[0].answer, "A".into());
    assert_eq!(accepted.note, "Done");

    let mut reload = SseTcpClient::connect(addr).await;
    let (_, data) = tokio::time::timeout(Duration::from_secs(3), reload.read_next_event())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_str::<SessionSnapshot>(&data).unwrap(),
        snap2
    );
    assert!(!snap2.answer_delivered);
    session.wait_for_response(turn_id).await.unwrap();
    let (_, data) = tokio::time::timeout(Duration::from_secs(3), client.read_next_event())
        .await
        .unwrap()
        .unwrap();
    let delivered: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert!(delivered.answer_delivered);
    session
        .progress(session.session_id(), turn_id, "確認中")
        .unwrap();
    let mut reconnect = SseTcpClient::connect(addr).await;
    let (_, data) = tokio::time::timeout(Duration::from_secs(3), reconnect.read_next_event())
        .await
        .unwrap()
        .unwrap();
    let restored: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert!(restored.answer_delivered);
    assert_eq!(restored.progress.as_deref(), Some("確認中"));
    session.present(sample_screen("Next")).unwrap();
    assert!(session.snapshot().response.is_none());

    server.close_and_wait(CloseReason::AiClosed).await;
}

#[tokio::test]
async fn sse_over_real_tcp_never_regresses_turns_under_rapid_updates() {
    let session = SessionManager::new();
    let mut server = start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let addr = server.addr();

    let mut client = tokio::time::timeout(Duration::from_secs(3), SseTcpClient::connect(addr))
        .await
        .expect("timed out connecting to SSE");

    let (_ev, data) = tokio::time::timeout(Duration::from_secs(3), client.read_next_event())
        .await
        .expect("timed out reading initial event")
        .unwrap();
    let snap0: SessionSnapshot = serde_json::from_str(&data).unwrap();
    assert_eq!(snap0.turn_id, 0);

    for i in 1..=40 {
        let _ = session
            .present(sample_screen(&format!("Turn {i}")))
            .unwrap();
    }

    let mut last_turn = 0u64;
    loop {
        let (ev, data) = tokio::time::timeout(Duration::from_secs(3), client.read_next_event())
            .await
            .expect("timed out waiting for latest turn")
            .unwrap();
        assert_eq!(ev, "state");
        let snap: SessionSnapshot = serde_json::from_str(&data).unwrap();
        assert!(
            snap.turn_id >= last_turn,
            "SSE regressed from turn {last_turn} to {}",
            snap.turn_id
        );
        last_turn = snap.turn_id;
        if last_turn == 40 {
            break;
        }
    }

    let extra = tokio::time::timeout(Duration::from_millis(150), client.read_next_event()).await;
    if let Ok(Some((_ev, data))) = extra {
        let snap: SessionSnapshot = serde_json::from_str(&data).unwrap();
        assert!(
            snap.turn_id >= 40,
            "stale turn {} arrived after turn 40",
            snap.turn_id
        );
    }

    server.close_and_wait(CloseReason::AiClosed).await;
}
