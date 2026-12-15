use super::*;

#[test]
fn present_with_sse_rejects_continuation_atomically_during_pending_tab_closing() {
    let manager = SessionManager::new();
    let turn1 = manager.present(sample_screen("Turn 1")).unwrap();
    let sse = manager.register_sse_client();
    let ticket = match manager.begin_tab_closing(None, Some(turn1)) {
        TabClosingAction::Scheduled(ticket) => ticket,
        other => panic!("expected Scheduled, got {other:?}"),
    };

    // Without allow_during_tab_closing, present_with_sse must not advance turn_id
    let returned = match manager.present_with_sse(sample_screen("Turn 2"), false, None) {
        PresentAttempt::PendingTabClosing(screen) => screen,
        _ => panic!("expected PendingTabClosing"),
    };
    assert_eq!(returned.title, "Turn 2");
    assert_eq!(manager.snapshot().turn_id, turn1);

    // Because turn_id did not advance, closing timer can still complete TabClosed
    drop(sse);
    assert!(manager.complete_tab_closing(ticket, CloseReason::TabClosed));
    assert!(manager.is_closed());
    assert_eq!(manager.close_reason(), Some(CloseReason::TabClosed));
}

#[test]
fn initial_state_is_idle() {
    let manager = SessionManager::new();
    assert_eq!(
        manager.snapshot(),
        SessionSnapshot {
            answer_revision: 0,
            withdrawn: None,
            updated_from: None,
            answer_delivered: false,
            progress: None,
            response: None,
            threads: vec![],
            session_id: manager.session_id().to_string(),
            status: SessionStatus::Idle,
            turn_id: 0,
            screen: None,
        }
    );
}

#[tokio::test]
async fn present_updates_state_increments_turn_and_notifies_watchers() {
    let manager = SessionManager::new();
    let mut rx_events = manager.subscribe();
    assert_eq!(rx_events.borrow().turn_id, 0);

    let screen = sample_screen("Turn 1");
    let turn_id = manager.present(screen.clone()).unwrap();

    assert_eq!(turn_id, 1);
    let expected = SessionSnapshot {
        answer_revision: 0,
        withdrawn: None,
        updated_from: None,
        answer_delivered: false,
        progress: None,
        response: None,
        threads: vec![],
        session_id: manager.session_id().to_string(),
        status: SessionStatus::AwaitingInput,
        turn_id: 1,
        screen: Some(screen),
    };
    assert_eq!(manager.snapshot(), expected);
    rx_events.changed().await.unwrap();
    assert_eq!(*rx_events.borrow_and_update(), expected);
}

#[tokio::test]
async fn close_transitions_to_closed_preserves_screen_and_resolves_waiter() {
    let manager = SessionManager::new();
    let screen = sample_screen("Keep Visible");
    let turn1 = manager.present(screen.clone()).unwrap();

    let waiter_mgr = manager.clone();
    let waiter = tokio::spawn(async move { waiter_mgr.wait_for_response(turn1).await });
    tokio::task::yield_now().await;

    assert!(manager.close(CloseReason::UserEnded));
    assert!(!manager.close(CloseReason::AiClosed));
    assert!(manager.is_closed());
    assert_eq!(manager.close_reason(), Some(CloseReason::UserEnded));
    assert_eq!(
        manager.snapshot(),
        SessionSnapshot {
            answer_revision: 0,
            withdrawn: None,
            updated_from: None,
            answer_delivered: false,
            progress: None,
            response: None,
            threads: vec![],
            session_id: manager.session_id().to_string(),
            status: SessionStatus::Closed,
            turn_id: turn1,
            screen: Some(screen),
        }
    );

    let res = tokio::time::timeout(Duration::from_secs(3), waiter)
        .await
        .expect("waiter should wake on close")
        .unwrap()
        .unwrap();
    assert_eq!(
        res,
        WaitResponse::Closed {
            turn_id: turn1,
            reason: CloseReason::UserEnded,
        }
    );

    // Late waiter on the closed turn also gets Closed immediately
    let late = tokio::time::timeout(Duration::from_secs(1), manager.wait_for_response(turn1))
        .await
        .expect("late waiter should resolve immediately")
        .unwrap();
    assert_eq!(late, res);

    // Submit after close is rejected
    let submit_err = manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: turn1,
            answers: BTreeMap::new(),
            note: String::new(),
        })
        .unwrap_err();
    assert_eq!(submit_err, SubmitError::NotAwaitingInput);
}

#[test]
fn present_after_close_does_not_overwrite_closed_state() {
    let manager = SessionManager::new();
    let screen1 = sample_screen("Before Close");
    let turn1 = manager.present(screen1.clone()).unwrap();
    let mut rx = manager.subscribe();
    assert!(manager.close(CloseReason::UserEnded));

    let rejected = manager.present(sample_screen("After Close")).unwrap_err();
    assert_eq!(rejected.title, "After Close");

    assert!(manager.is_closed());
    assert_eq!(manager.close_reason(), Some(CloseReason::UserEnded));
    assert_eq!(
        manager.snapshot(),
        SessionSnapshot {
            answer_revision: 0,
            withdrawn: None,
            updated_from: None,
            answer_delivered: false,
            progress: None,
            response: None,
            threads: vec![],
            session_id: manager.session_id().to_string(),
            status: SessionStatus::Closed,
            turn_id: turn1,
            screen: Some(screen1.clone()),
        }
    );
    assert_eq!(
        rx.borrow_and_update().clone(),
        SessionSnapshot {
            answer_revision: 0,
            withdrawn: None,
            updated_from: None,
            answer_delivered: false,
            progress: None,
            response: None,
            threads: vec![],
            session_id: manager.session_id().to_string(),
            status: SessionStatus::Closed,
            turn_id: turn1,
            screen: Some(screen1),
        }
    );
}

#[test]
fn complete_tab_closing_enforces_latest_ticket_and_turn_atomically() {
    let manager = SessionManager::new();
    let _turn1 = manager.present(sample_screen("Tab Ticket")).unwrap();
    let g1 = manager.register_sse_client();
    let g2 = manager.register_sse_client();

    let TabClosingAction::Scheduled(ticket1) = manager.begin_tab_closing(None, None) else {
        panic!("expected scheduled ticket1");
    };
    drop(g1);
    let TabClosingAction::Scheduled(ticket2) = manager.begin_tab_closing(None, None) else {
        panic!("expected scheduled ticket2");
    };
    drop(g2);

    // Older ticket must not close even when active_clients == 0
    assert!(!manager.complete_tab_closing(ticket1, CloseReason::TabClosed));
    assert!(!manager.is_closed());

    // Presenting a new turn invalidates ticket2 too
    let _turn2 = manager.present(sample_screen("Turn 2")).unwrap();
    assert!(!manager.complete_tab_closing(ticket2, CloseReason::TabClosed));
    assert!(!manager.is_closed());

    // Stale tab-closing notification from Turn 1 does not schedule close; requests reopen check
    assert!(matches!(
        manager.begin_tab_closing(Some("tab-1"), Some(1)),
        TabClosingAction::StaleTurnReopenCheck { turn_id: 2, .. }
    ));

    // Fresh ticket on Turn 2 closes cleanly when no tab connects
    let TabClosingAction::Scheduled(ticket3) = manager.begin_tab_closing(None, Some(2)) else {
        panic!("expected scheduled ticket3");
    };
    assert!(manager.complete_tab_closing(ticket3, CloseReason::TabClosed));
    assert!(manager.is_closed());
    assert_eq!(manager.close_reason(), Some(CloseReason::TabClosed));
    assert_eq!(
        manager.begin_tab_closing(None, None),
        TabClosingAction::Ignored
    );
}

#[test]
fn sse_status_tracks_active_clients_and_monotonic_connect_seq() {
    let manager = SessionManager::new();
    assert_eq!(manager.sse_status(), (0, 0));

    let g1 = manager.register_sse_client();
    assert_eq!(manager.sse_status(), (1, 1));

    let g2 = manager.register_sse_client();
    assert_eq!(manager.sse_status(), (2, 2));

    drop(g1);
    assert_eq!(manager.sse_status(), (1, 2));

    drop(g2);
    assert_eq!(manager.sse_status(), (0, 2));

    let g3 = manager.register_sse_client();
    assert_eq!(manager.sse_status(), (1, 3));
    drop(g3);
}

#[tokio::test]
async fn slow_watcher_never_receives_stale_regressing_turns() {
    let manager = SessionManager::new();
    let mut rx = manager.subscribe();
    assert_eq!(rx.borrow().turn_id, 0);

    for i in 1..=40 {
        let _ = manager
            .present(sample_screen(&format!("Turn {i}")))
            .unwrap();
    }

    rx.changed().await.unwrap();
    let latest = rx.borrow_and_update().clone();
    assert_eq!(latest.turn_id, 40);
    assert_eq!(latest.status, SessionStatus::AwaitingInput);
}

#[tokio::test]
async fn state_updated_at_and_activity_notifier_track_transitions_only() {
    let (activity_tx, mut activity_rx) = watch::channel(Instant::now());
    let manager = SessionManager::with_activity_notifier(activity_tx);
    let initial_updated = manager.state_updated_at();

    tokio::time::sleep(Duration::from_millis(20)).await;
    // Read-only queries do not advance state_updated_at or notify activity
    let _ = manager.snapshot();
    let _ = manager.sse_status();
    assert_eq!(manager.state_updated_at(), initial_updated);
    assert!(!activity_rx.has_changed().unwrap());

    // present advances timestamp and notifies activity
    let turn_id = manager.present(sample_screen("Turn 1")).unwrap();
    assert!(activity_rx.has_changed().unwrap());
    let after_present = *activity_rx.borrow_and_update();
    assert_eq!(manager.state_updated_at(), after_present);
    assert!(after_present > initial_updated);

    tokio::time::sleep(Duration::from_millis(20)).await;
    // submit advances timestamp and notifies activity
    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::new(),
            note: "ok".to_string(),
        })
        .unwrap();
    assert!(activity_rx.has_changed().unwrap());
    let after_submit = *activity_rx.borrow_and_update();
    assert_eq!(manager.state_updated_at(), after_submit);
    assert!(after_submit > after_present);

    manager.wait_for_response(turn_id).await.unwrap();
    assert!(!activity_rx.has_changed().unwrap());
    manager
        .progress(manager.session_id(), turn_id, "確認中")
        .unwrap();
    assert!(activity_rx.has_changed().unwrap());
    activity_rx.borrow_and_update();
    assert_eq!(manager.state_updated_at(), after_submit);

    tokio::time::sleep(Duration::from_millis(20)).await;
    // close advances timestamp and notifies activity
    assert!(manager.close(CloseReason::UserEnded));
    assert!(activity_rx.has_changed().unwrap());
    let after_close = *activity_rx.borrow_and_update();
    assert_eq!(manager.state_updated_at(), after_close);
    assert!(after_close > after_submit);

    // duplicate close is a no-op and does not notify
    assert!(!manager.close(CloseReason::AiClosed));
    assert!(!activity_rx.has_changed().unwrap());
}
