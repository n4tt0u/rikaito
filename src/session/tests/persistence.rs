use std::fs;
use std::path::{Path, PathBuf};

use super::*;
use crate::store::load_record;

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let pid = std::process::id();
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("rikaito-session-test-{label}-{pid}-{seq}"));
        fs::create_dir_all(&path).expect("failed to create temp test directory");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn unopened_turn_reset_persists_and_wakes_waiters_for_the_same_turn_only() {
    for open_error in [None, Some("display unavailable")] {
        let tmp = TempDir::new("unopened-turn");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root.clone());
        let (activity_tx, mut activity) = watch::channel(Instant::now());
        let manager = SessionManager::with_store(Some(activity_tx), writer.clone());
        let turn_id = manager.present(sample_screen("Not opened")).unwrap();
        activity.borrow_and_update();
        let mut snapshots = manager.subscribe();
        let reset = |turn| match open_error {
            Some(message) => manager.fail_unopened_turn(turn, message.to_owned()),
            None => manager.abort_unopened_turn(turn),
        };

        assert!(!reset(turn_id + 1));
        assert_eq!(manager.snapshot().status, SessionStatus::AwaitingInput);
        assert!(!snapshots.has_changed().unwrap());
        assert!(!activity.has_changed().unwrap());

        let wait = manager.wait_for_response(turn_id);
        tokio::pin!(wait);
        tokio::select! {
            biased;
            result = &mut wait => panic!("turn is still waiting: {result:?}"),
            _ = std::future::ready(()) => {}
        }

        assert!(reset(turn_id));
        assert!(activity.has_changed().unwrap());
        assert!(snapshots.has_changed().unwrap());
        let snapshot = snapshots.borrow_and_update().clone();
        assert_eq!(snapshot.status, SessionStatus::Idle);
        assert_eq!(snapshot.turn_id, turn_id);
        assert!(snapshot.screen.is_none());
        assert!(snapshot.threads.is_empty());

        let error = match open_error {
            Some(message) => WaitError::BrowserOpenFailed(message.to_owned()),
            None => WaitError::NotAwaitingInput,
        };
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(1), wait)
                .await
                .unwrap(),
            Err(error),
        );

        writer.flush();
        let loaded = load_record(&sessions_root, manager.record_id().unwrap()).unwrap();
        assert_eq!(loaded.meta.status, SessionStatus::Idle);
        assert_eq!(loaded.meta.turn_id, turn_id);
        assert_eq!(loaded.turns.len(), 1);
        assert!(loaded.turns[0].screen.is_none());

        activity.borrow_and_update();
        assert!(!reset(turn_id));
        assert!(!snapshots.has_changed().unwrap());
        assert!(!activity.has_changed().unwrap());
    }
}

#[test]
fn store_present_comment_reply_submit_persists_meta_and_turns_after_flush() {
    let tmp = TempDir::new("present-submit");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());
    let manager = SessionManager::with_store(None, writer.clone());

    let screen = sample_screen("Turn 1");
    let turn1 = manager.present(screen.clone()).unwrap();
    manager
        .comment(CommentRequest {
            page_drawing: None,
            session_id: manager.session_id().to_string(),
            turn_id: turn1,
            start: 3,
            end: 8,
            quote: "Hello".to_string(),
            revision: 0,
            message: "質問です".to_string(),
            drawing: None,
        })
        .unwrap();
    manager
        .reply(CommentRequest {
            page_drawing: None,
            session_id: manager.session_id().to_string(),
            turn_id: turn1,
            start: 3,
            end: 8,
            quote: "Hello".to_string(),
            revision: 1,
            message: "回答です".to_string(),
            drawing: None,
        })
        .unwrap();
    manager
        .submit(RespondRequest {
            page_drawing: None,
            drawings: Vec::new(),
            session_id: String::new(),
            turn_id: turn1,
            answers: BTreeMap::from([("q1".to_string(), "A".into())]),
            note: "OK".to_string(),
        })
        .unwrap();
    writer.flush();

    let record_id = manager.record_id().expect("store should expose record_id");
    assert_eq!(record_id, manager.session_id());
    let loaded = load_record(&sessions_root, record_id).expect("record should load");

    assert_eq!(loaded.meta.version, META_VERSION);
    assert_eq!(loaded.meta.record_id, record_id);
    assert_eq!(loaded.meta.session_id, manager.session_id());
    assert_eq!(loaded.meta.status, SessionStatus::Submitted);
    assert_eq!(loaded.meta.close_reason, None);
    assert_eq!(loaded.meta.turn_id, turn1);
    assert_eq!(loaded.meta.title, Some("Turn 1".to_string()));
    assert_eq!(loaded.meta.turn_count, 1);
    assert_eq!(loaded.meta.last_close_reason, None);

    assert_eq!(loaded.turns.len(), 1);
    assert_eq!(loaded.turns[0].turn_id, turn1);
    assert_eq!(loaded.turns[0].screen, Some(screen));
    assert_eq!(loaded.turns[0].threads, manager.snapshot().threads);
    assert_eq!(
        loaded.turns[0].response,
        Some(UserResponse {
            corrections: vec![],
            page_drawing: None,
            title: "Turn 1".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Pick one".to_string(),
                answer: "A".into(),
            }],
            note: "OK".to_string(),
            image_path: None,
            drawings: Vec::new(),
        })
    );
}

#[tokio::test]
async fn restored_wait_ignores_answers_beyond_committed_turn() {
    let tmp = TempDir::new("interrupted-save");
    let root = tmp.path();
    let writer = StoreWriter::new(root.to_owned());
    let manager = SessionManager::with_store(None, writer.clone());
    let id = manager.record_id().unwrap().to_owned();
    let meta = root.join(&id).join("meta.json");
    let answer = |turn_id, note: &str| RespondRequest {
        session_id: String::new(),
        turn_id,
        answers: BTreeMap::new(),
        note: note.to_owned(),
        drawings: Vec::new(),
        page_drawing: None,
    };
    let first = manager.present(sample_screen("First")).unwrap();
    manager.submit(answer(first, "saved")).unwrap();
    writer.flush();
    let committed = fs::read(&meta).unwrap();
    let second = manager.present(sample_screen("Old")).unwrap();
    manager.submit(answer(second, "stale")).unwrap();
    drop(manager);
    writer.flush();
    // Simulate interruption after replacing the turn file but before replacing meta.
    fs::write(meta, committed).unwrap();

    let file = crate::store::lock_record(root, &id).unwrap();
    let loaded = load_record(root, &id).unwrap();
    let history = loaded.turns.clone();
    let restored = SessionManager::restored(writer.clone(), loaded, file);
    let next = restored.present(sample_screen("New")).unwrap();
    assert_eq!(next, second);
    let wait = restored.wait_for_response(next);
    tokio::pin!(wait);
    assert!(
        tokio::time::timeout(Duration::ZERO, &mut wait)
            .await
            .is_err()
    );
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].response.as_ref().unwrap().note, "saved");
    restored.submit(answer(next, "fresh")).unwrap();
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(1), wait).await.unwrap().unwrap(),
        WaitResponse::Submitted { title, note, .. } if title == "New" && note == "fresh"
    ));
    writer.flush();
    let saved = load_record(root, &id).unwrap();
    assert_eq!(saved.meta.turn_count, 2);
    let turns = saved.turns;
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[0], history[0]);
    assert_eq!(turns[1].response.as_ref().unwrap().note, "fresh");
}

#[tokio::test]
async fn restored_manager_matches_snapshot_and_responses_with_new_session_id() {
    let tmp = TempDir::new("restored");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());
    let manager1 = SessionManager::with_store(None, writer.clone());

    let turn1 = manager1.present(sample_screen("First")).unwrap();
    manager1
        .submit(RespondRequest {
            page_drawing: None,
            drawings: Vec::new(),
            session_id: String::new(),
            turn_id: turn1,
            answers: BTreeMap::from([("q1".to_string(), "A".into())]),
            note: "first note".to_string(),
        })
        .unwrap();

    let turn2 = manager1.present(sample_screen("Second")).unwrap();
    manager1
        .comment(CommentRequest {
            page_drawing: None,
            session_id: manager1.session_id().to_string(),
            turn_id: turn2,
            start: 3,
            end: 8,
            quote: "Hello".to_string(),
            revision: 0,
            message: "気になる点".to_string(),
            drawing: None,
        })
        .unwrap();
    assert!(manager1.close(CloseReason::TabClosed));

    let record_id = manager1.record_id().unwrap();
    let loaded = load_record(&sessions_root, record_id).expect("record should load");
    let manager2 = {
        let file = crate::store::lock_record(&sessions_root, &loaded.meta.record_id).unwrap();
        SessionManager::restored(writer, loaded, file)
    };

    assert_ne!(manager2.session_id(), manager1.session_id());
    manager1.revive();
    assert!(manager1.is_closed());
    assert_eq!(manager2.record_id(), Some(record_id));
    assert_eq!(manager2.close_reason(), Some(CloseReason::TabClosed));
    assert_eq!(manager2.last_close_reason(), None);
    assert!(!manager2.has_uncollected_closed_turn());

    let snap1 = manager1.snapshot();
    let snap2 = manager2.snapshot();
    assert_eq!(snap2.session_id, manager2.session_id());
    assert_ne!(snap2.session_id, snap1.session_id);
    assert_eq!(snap2.status, snap1.status);
    assert_eq!(snap2.turn_id, snap1.turn_id);
    assert_eq!(snap2.screen, snap1.screen);
    assert_eq!(snap2.threads, snap1.threads);

    let wait1 = manager2.wait_for_response(turn1).await.unwrap();
    assert_eq!(
        wait1,
        WaitResponse::Submitted {
            corrections: vec![],
            page_drawing: None,
            turn_id: turn1,
            title: "First".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Pick one".to_string(),
                answer: "A".into(),
            }],
            note: "first note".to_string(),
            image_path: None,
            drawings: Vec::new(),
        }
    );

    let wait2 = manager2.wait_for_response(turn2).await.unwrap();
    assert_eq!(
        wait2,
        WaitResponse::Closed {
            turn_id: turn2,
            reason: CloseReason::TabClosed,
        }
    );
}

#[test]
fn close_and_complete_tab_closing_flush_meta_before_returning() {
    let tmp = TempDir::new("close-flush");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());
    let manager = SessionManager::with_store(None, writer.clone());

    let turn1 = manager.present(sample_screen("Close Flush")).unwrap();
    assert!(manager.close(CloseReason::UserEnded));

    // Do not call writer.flush() here: close() itself must have flushed.
    let loaded = load_record(&sessions_root, manager.record_id().unwrap())
        .expect("meta.json should be flushed when close returns");
    assert_eq!(loaded.meta.status, SessionStatus::Closed);
    assert_eq!(loaded.meta.close_reason, Some(CloseReason::UserEnded));
    assert_eq!(loaded.meta.turn_id, turn1);

    // Already-closed fast return must also flush and keep existing reason.
    assert!(!manager.close(CloseReason::AiClosed));
    let loaded_again = load_record(&sessions_root, manager.record_id().unwrap()).unwrap();
    assert_eq!(loaded_again.meta.close_reason, Some(CloseReason::UserEnded));

    // complete_tab_closing also flushes before returning.
    let manager2 = SessionManager::with_store(None, writer);
    let tab_turn = manager2.present(sample_screen("Tab Close Flush")).unwrap();
    let sse = manager2.register_sse_client();
    let TabClosingAction::Scheduled(ticket) = manager2.begin_tab_closing(None, Some(tab_turn))
    else {
        panic!("expected Scheduled ticket");
    };
    drop(sse);
    assert!(manager2.complete_tab_closing(ticket, CloseReason::TabClosed));

    let loaded2 = load_record(&sessions_root, manager2.record_id().unwrap())
        .expect("meta.json should be flushed when complete_tab_closing returns");
    assert_eq!(loaded2.meta.status, SessionStatus::Closed);
    assert_eq!(loaded2.meta.close_reason, Some(CloseReason::TabClosed));
    assert_eq!(loaded2.meta.turn_id, tab_turn);
}

#[tokio::test]
async fn revived_turn_requires_its_own_collection() {
    let manager = SessionManager::new();
    let turn1 = manager.present(sample_screen("Turn 1")).unwrap();
    assert!(manager.close(CloseReason::TabClosed));
    assert!(manager.has_uncollected_closed_turn());
    let _ = manager.wait_for_response(turn1).await.unwrap();
    assert!(!manager.has_uncollected_closed_turn());

    manager.revive();
    let _turn2 = manager.present(sample_screen("Turn 2")).unwrap();
    assert!(manager.close(CloseReason::UserEnded));
    assert!(manager.has_uncollected_closed_turn());
}

#[test]
fn revive_clears_closed_and_preserves_last_close_reason() {
    let tmp = TempDir::new("revive");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());
    let manager = SessionManager::with_store(None, writer.clone());

    let turn1 = manager.present(sample_screen("Turn 1")).unwrap();
    assert!(manager.close(CloseReason::UserEnded));
    let loaded = load_record(&sessions_root, manager.record_id().unwrap()).unwrap();

    let restored = {
        let file = crate::store::lock_record(&sessions_root, &loaded.meta.record_id).unwrap();
        SessionManager::restored(writer.clone(), loaded, file)
    };
    restored.revive();
    assert!(!restored.is_closed());
    assert_eq!(restored.close_reason(), None);
    assert_eq!(restored.snapshot().status, SessionStatus::Idle);
    assert_eq!(restored.last_close_reason(), Some(CloseReason::UserEnded));
    writer.flush();

    let after_revive = load_record(&sessions_root, restored.record_id().unwrap()).unwrap();
    assert_eq!(after_revive.meta.status, SessionStatus::Idle);
    assert_eq!(after_revive.meta.close_reason, None);
    assert_eq!(
        after_revive.meta.last_close_reason,
        Some(CloseReason::UserEnded)
    );
    assert_eq!(after_revive.meta.turn_id, turn1);
    assert_eq!(after_revive.meta.turn_count, 1);

    let turn2 = restored.present(sample_screen("Turn 2")).unwrap();
    assert_eq!(turn2, 2);
    // revive is a no-op when not Closed.
    restored.revive();
    assert_eq!(restored.snapshot().status, SessionStatus::AwaitingInput);
    assert_eq!(restored.last_close_reason(), Some(CloseReason::UserEnded));
    writer.flush();

    let after_turn2 = load_record(&sessions_root, restored.record_id().unwrap()).unwrap();
    assert_eq!(after_turn2.meta.turn_id, 2);
    assert_eq!(after_turn2.meta.turn_count, 2);
    assert_eq!(
        after_turn2.meta.last_close_reason,
        Some(CloseReason::UserEnded)
    );
    assert_eq!(after_turn2.turns.len(), 2);
}

#[test]
fn abort_and_fail_unopened_turn_persist_screen_none() {
    let tmp = TempDir::new("abort-fail");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());
    let manager = SessionManager::with_store(None, writer.clone());

    let turn1 = manager.present(sample_screen("Aborted")).unwrap();
    assert!(manager.abort_unopened_turn(turn1));

    let turn2 = manager.present(sample_screen("Failed")).unwrap();
    assert!(manager.fail_unopened_turn(turn2, "browser failed".to_string()));
    writer.flush();

    let loaded = load_record(&sessions_root, manager.record_id().unwrap()).unwrap();
    assert_eq!(loaded.meta.status, SessionStatus::Idle);
    assert_eq!(loaded.meta.title, None);
    assert_eq!(loaded.meta.turn_id, 2);
    assert_eq!(loaded.meta.turn_count, 2);
    assert_eq!(loaded.turns.len(), 2);
    assert_eq!(loaded.turns[0].turn_id, 1);
    assert_eq!(loaded.turns[0].screen, None);
    assert_eq!(loaded.turns[1].turn_id, 2);
    assert_eq!(loaded.turns[1].screen, None);
}
