use super::*;
use crate::store::SessionMeta;

#[tokio::test]
async fn persisted_tab_closed_session_shows_resumable_status_and_reopens_with_history_across_instances()
 {
    use crate::model::{CommentRequest, RespondRequest, WaitResponse};
    use std::collections::BTreeMap;

    let tmp = TempDir::new("tab-closed-reopen");
    let opened1 = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server1 = RikaitoMcp::new(recording_opener(Arc::clone(&opened1), Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true)
        .with_tab_close_grace(Duration::from_millis(80));

    let raw1 = server1
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!pres1.resumed);
    assert_eq!(pres1.turn_id, 1);

    let (session1, _) = server1.active_session().await.unwrap();
    assert_eq!(pres1.session_id, session1.session_id());

    session1
        .comment(CommentRequest {
            page_drawing: None,
            session_id: pres1.session_id.clone(),
            turn_id: 1,
            start: 0,
            end: 7,
            quote: "Summary".to_string(),
            revision: 0,
            message: "Need details".to_string(),
            drawing: None,
        })
        .unwrap();
    session1
        .reply(CommentRequest {
            page_drawing: None,
            session_id: pres1.session_id.clone(),
            turn_id: 1,
            start: 0,
            end: 7,
            quote: "Summary".to_string(),
            revision: 1,
            message: "Here are details".to_string(),
            drawing: None,
        })
        .unwrap();
    session1
        .submit(RespondRequest {
            page_drawing: None,
            session_id: pres1.session_id.clone(),
            turn_id: 1,
            answers: BTreeMap::from([("q1".to_string(), "Plan A".into())]),
            note: "Go with A".to_string(),
            drawings: Vec::new(),
        })
        .unwrap();

    let raw2 = server1
        .present_screen(sample_screen("Turn 2"))
        .await
        .unwrap();
    let pres2: PresentResponse =
        serde_json::from_str(raw2.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!pres2.resumed);
    assert_eq!(pres2.turn_id, 2);
    assert_eq!(pres2.session_id, pres1.session_id);

    session1
        .comment(CommentRequest {
            page_drawing: None,
            session_id: pres1.session_id.clone(),
            turn_id: 2,
            start: 0,
            end: 7,
            quote: "Summary".to_string(),
            revision: 0,
            message: "Turn 2 question".to_string(),
            drawing: None,
        })
        .unwrap();

    // Simulate tab closing with grace elapsed
    let port1 = parse_port(&pres1.url);
    let sse = session1.register_sse_client();
    let sid1 = pres1.session_id.clone();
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
    assert!(server1.active_session().await.is_none());

    // New RikaitoMcp instance pointing at the same data_dir
    let opened2 = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server2 = RikaitoMcp::new(recording_opener(Arc::clone(&opened2), Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);

    let status_raw = server2.status_snapshot().await.unwrap();
    let status: StatusResponse =
        serde_json::from_str(status_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!status.active);
    assert_eq!(
        status.session_id.as_deref(),
        Some(pres1.session_id.as_str())
    );
    assert_eq!(status.status, SessionStatus::Closed);
    assert_eq!(status.turn_id, 2);
    assert_eq!(status.title.as_deref(), Some("Turn 2"));
    assert_eq!(status.url, None);
    assert_eq!(status.connected_clients, 0);
    assert_eq!(status.close_reason, Some(CloseReason::TabClosed));
    assert_eq!(status.elapsed_seconds, 0);
    assert!(status.resumable);

    // Reopen with session=latest restores history and issues a new session_id
    let reopen_raw = server2
        .present_screen(
            PresentRequest::from(sample_screen("Turn 3")).with_session(SessionChoice::Latest),
        )
        .await
        .unwrap();
    let reopened: PresentResponse =
        serde_json::from_str(reopen_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(reopened.resumed);
    assert_ne!(reopened.session_id, pres1.session_id);
    assert_eq!(reopened.turn_id, 3);

    let (session2, _) = server2.active_session().await.unwrap();
    assert_eq!(session2.session_id(), reopened.session_id);
    assert_eq!(session2.record_id(), Some(pres1.session_id.as_str()));
    assert_eq!(session2.last_close_reason(), Some(CloseReason::TabClosed));

    match session2.wait_for_response(1).await.unwrap() {
        WaitResponse::Submitted {
            turn_id,
            answers,
            note,
            ..
        } => {
            assert_eq!(turn_id, 1);
            assert_eq!(answers[0].answer, "Plan A".into());
            assert_eq!(note, "Go with A");
        }
        other => panic!("expected restored Submitted response, got {other:?}"),
    }

    server2.shutdown().await;

    let loaded = store::load_record(&tmp.path().join("sessions"), &pres1.session_id)
        .expect("persisted record should load");
    assert_eq!(loaded.turns.len(), 3);
    assert_eq!(loaded.turns[0].threads.len(), 1);
    assert_eq!(
        loaded.turns[0].threads[0].messages,
        vec!["Need details".to_string(), "Here are details".to_string()]
    );
    assert!(loaded.turns[0].response.is_some());
    assert_eq!(loaded.turns[1].threads.len(), 1);
    assert_eq!(
        loaded.turns[1].threads[0].messages,
        vec!["Turn 2 question".to_string()]
    );
    assert_eq!(loaded.meta.last_close_reason, Some(CloseReason::TabClosed));
}

#[tokio::test]
async fn restored_dialogue_stays_closed_until_http_start_succeeds() {
    let tmp = TempDir::new("restore-start");
    let mcp = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);
    mcp.present_screen(sample_screen("Original")).await.unwrap();
    let (session, _) = mcp.active_session().await.unwrap();
    session.close(CloseReason::UserEnded);
    let restored = mcp.restore_session(SessionChoice::Latest).unwrap().unwrap();
    assert!(restored.is_closed());
    let mut active = mcp.start_active_server(Some(restored)).await.unwrap();
    assert!(!active.server.session().is_closed());
    active.server.close_and_wait(CloseReason::AiClosed).await;
    mcp.shutdown().await;
}

#[tokio::test]
async fn persisted_user_ended_blocks_default_present_across_new_mcp_instance() {
    let tmp = TempDir::new("user-ended");
    let server1 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);

    let raw1 = server1
        .present_screen(sample_screen("Turn 1"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    let port1 = parse_port(&pres1.url);

    let mut stream = TcpStream::connect(("127.0.0.1", port1)).await.unwrap();
    stream
            .write_all(
                format!(
                    "POST /api/close?session_id={} HTTP/1.1\r\nHost: 127.0.0.1:{port1}\r\nOrigin: http://127.0.0.1:{port1}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    pres1.session_id
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    let mut resp = Vec::new();
    stream.read_to_end(&mut resp).await.unwrap();
    assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200"));

    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(server1.active_session().await.is_none());

    let server2 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);
    let cont = server2
        .present_screen(sample_screen("Continuation Without Reopen"))
        .await
        .unwrap();
    let closed: PresentClosedResponse =
        serde_json::from_str(cont.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_eq!(closed.status, SessionStatus::Closed);
    assert_eq!(closed.reason, CloseReason::UserEnded);
    assert!(server2.active_session().await.is_none());
    let fresh = server2
        .present_screen(
            PresentRequest::from(sample_screen("Unrelated")).with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    let fresh: PresentResponse =
        serde_json::from_str(&fresh.content[0].as_text().unwrap().text).unwrap();
    assert!(!fresh.resumed);
    assert_eq!(fresh.turn_id, 1);
    assert_ne!(fresh.session_id, pres1.session_id);
    server2.shutdown().await;
}

#[tokio::test]
async fn persisted_ai_closed_allows_default_present_as_new_session_and_creates_new_record() {
    let tmp = TempDir::new("ai-closed");
    let server1 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);

    let raw1 = server1
        .present_screen(sample_screen("Session 1"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    let _ = server1.close_session().await.unwrap();

    let server2 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);

    let st_raw = server2.status_snapshot().await.unwrap();
    let st: StatusResponse =
        serde_json::from_str(st_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!st.active);
    assert_eq!(st.status, SessionStatus::Closed);
    assert_eq!(st.close_reason, Some(CloseReason::AiClosed));
    assert!(st.resumable);
    assert_eq!(st.session_id.as_deref(), Some(pres1.session_id.as_str()));

    let raw2 = server2
        .present_screen(sample_screen("Session 2"))
        .await
        .unwrap();
    let pres2: PresentResponse =
        serde_json::from_str(raw2.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!pres2.resumed);
    assert_eq!(pres2.turn_id, 1);
    assert_ne!(pres2.session_id, pres1.session_id);

    server2.shutdown().await;

    let metas = store::list_metas(&tmp.path().join("sessions"));
    assert_eq!(metas.len(), 2);
}

#[tokio::test]
async fn persistence_disabled_preserves_legacy_status_and_present_shape() {
    let server = RikaitoMcp::new(Arc::new(|_| Ok(()))).with_no_open(true);

    let init_raw = server.status_snapshot().await.unwrap();
    let init_text = init_raw.content[0].as_text().unwrap().text.as_str();
    let init_val: serde_json::Value = serde_json::from_str(init_text).unwrap();
    assert!(
        init_val.get("session_id").is_none(),
        "session_id must be omitted when None: {init_val}"
    );
    assert_eq!(init_val["resumable"], false);
    let init_st: StatusResponse = serde_json::from_value(init_val).unwrap();
    assert!(!init_st.active);
    assert_eq!(init_st.session_id, None);
    assert!(!init_st.resumable);

    let pres_raw = server
        .present_screen(sample_screen("Legacy Session"))
        .await
        .unwrap();
    let pres: PresentResponse =
        serde_json::from_str(pres_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!pres.resumed);
    assert!(!pres.session_id.is_empty());

    let active_raw = server.status_snapshot().await.unwrap();
    let active_st: StatusResponse =
        serde_json::from_str(active_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(active_st.active);
    assert_eq!(
        active_st.session_id.as_deref(),
        Some(pres.session_id.as_str())
    );
    assert!(!active_st.resumable);

    let _ = server.close_session().await.unwrap();

    let closed_raw = server.status_snapshot().await.unwrap();
    let closed_st: StatusResponse =
        serde_json::from_str(closed_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!closed_st.active);
    assert_eq!(
        closed_st.session_id.as_deref(),
        Some(pres.session_id.as_str())
    );
    assert_eq!(closed_st.close_reason, Some(CloseReason::AiClosed));
    assert!(!closed_st.resumable);

    for choice in [SessionChoice::Latest, SessionChoice::RecordId("abc".into())] {
        let err = server
            .present_screen(PresentRequest::from(sample_screen("Disabled")).with_session(choice))
            .await
            .unwrap_err();
        assert_eq!(err.data.unwrap()["reason"], "persistence_disabled");
    }
    let reopen_raw = server
        .present_screen(
            PresentRequest::from(sample_screen("No Store Reopen")).with_session(SessionChoice::New),
        )
        .await
        .unwrap();
    let reopen: PresentResponse =
        serde_json::from_str(reopen_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!reopen.resumed);
    assert_ne!(reopen.session_id, pres.session_id);

    server.shutdown().await;
}

#[tokio::test]
async fn persisted_corrupt_current_turn_marks_not_resumable_and_rejects_resume() {
    let tmp = TempDir::new("corrupt-turn");
    let server1 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);

    let raw1 = server1
        .present_screen(sample_screen("Corruptible"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    let _ = server1.close_session().await.unwrap();

    let turn1_path = tmp
        .path()
        .join("sessions")
        .join(&pres1.session_id)
        .join("turns")
        .join("000001.json");
    std::fs::write(&turn1_path, b"{not valid json").unwrap();

    let server2 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 30)
        .with_no_open(true);

    let st_raw = server2.status_snapshot().await.unwrap();
    let st: StatusResponse =
        serde_json::from_str(st_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!st.active);
    assert_eq!(st.status, SessionStatus::Closed);
    assert_eq!(st.session_id.as_deref(), Some(pres1.session_id.as_str()));
    assert!(!st.resumable);

    let err = server2
        .present_screen(
            PresentRequest::from(sample_screen("Corrupt")).with_session(SessionChoice::Latest),
        )
        .await
        .unwrap_err();
    assert_eq!(err.data.unwrap()["reason"], "record_unavailable");
    assert!(server2.active_session().await.is_none());
    server2.shutdown().await;
}

#[tokio::test]
async fn persisted_present_sweeps_expired_records_excluding_active_and_status_ignores_expired() {
    let tmp = TempDir::new("ttl-sweep");
    let sessions_root = tmp.path().join("sessions");

    let ext_writer = StoreWriter::new(sessions_root.clone());
    let expired_time = store::now_ms() - 10 * store::MS_PER_DAY as i64;
    let expired_meta = SessionMeta {
        version: store::META_VERSION,
        record_id: "rec-expired".to_string(),
        session_id: "rec-expired".to_string(),
        created_at: expired_time,
        updated_at: expired_time,
        status: SessionStatus::Closed,
        close_reason: Some(CloseReason::AiClosed),
        turn_id: 1,
        title: Some("Expired".to_string()),
        turn_count: 1,
        last_close_reason: None,
    };
    let expired_turn = store::TurnRecord {
        turn_id: 1,
        screen: Some(sample_screen("Expired")),
        threads: Vec::new(),
        response: None,
    };
    ext_writer.write_turn(&expired_meta, &expired_turn);
    ext_writer.flush();

    let owner = store::lock_record(&sessions_root, "rec-expired").unwrap();
    let server1 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 1)
        .with_no_open(true);
    let err = server1
        .present_screen(
            PresentRequest::from(sample_screen("Expired"))
                .with_session(SessionChoice::RecordId("rec-expired".into())),
        )
        .await
        .unwrap_err();
    assert_eq!(err.data.unwrap()["reason"], "record_unavailable");
    drop(owner);
    let raw1 = server1
        .present_screen(sample_screen("Active Turn 1"))
        .await
        .unwrap();
    let pres1: PresentResponse =
        serde_json::from_str(raw1.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!sessions_root.join("rec-expired").exists());

    // Flush the async writer before checking the active record directory and backdating it.
    server1.persistence.as_ref().unwrap().writer.flush();
    assert!(sessions_root.join(&pres1.session_id).exists());
    let active_meta_path = sessions_root.join(&pres1.session_id).join("meta.json");
    let mut active_meta: SessionMeta =
        serde_json::from_slice(&std::fs::read(&active_meta_path).unwrap()).unwrap();
    active_meta.updated_at = expired_time;
    std::fs::write(&active_meta_path, serde_json::to_vec(&active_meta).unwrap()).unwrap();

    let raw2 = server1
        .present_screen(sample_screen("Active Turn 2"))
        .await
        .unwrap();
    let pres2: PresentResponse =
        serde_json::from_str(raw2.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert_eq!(pres2.turn_id, 2);
    assert!(sessions_root.join(&pres1.session_id).exists());

    server1.shutdown().await;

    // Backdate again after shutdown and confirm status treats expired record as absent.
    let mut closed_meta: SessionMeta =
        serde_json::from_slice(&std::fs::read(&active_meta_path).unwrap()).unwrap();
    closed_meta.updated_at = expired_time;
    std::fs::write(&active_meta_path, serde_json::to_vec(&closed_meta).unwrap()).unwrap();

    let server2 = RikaitoMcp::new(Arc::new(|_| Ok(())))
        .with_persistence(tmp.path().to_path_buf(), 1)
        .with_no_open(true);
    let st_raw = server2.status_snapshot().await.unwrap();
    let st: StatusResponse =
        serde_json::from_str(st_raw.content[0].as_text().unwrap().text.as_str()).unwrap();
    assert!(!st.active);
    assert_eq!(st.status, SessionStatus::Idle);
    assert_eq!(st.session_id, None);
    assert!(!st.resumable);
    assert!(sessions_root.join(&pres1.session_id).exists());
}
