use super::*;

#[tokio::test]
async fn withdrawal_and_wait_cannot_both_claim_the_original() {
    let session = SessionManager::new();
    let turn = session.present(figure_screen()).unwrap();
    let mut first = request(turn, vec![]);
    first.note = "original".into();
    let wait = session.wait_for_response(turn);
    tokio::pin!(wait);
    // Start waiting, then withdraw before the awakened waiter can take the lock.
    tokio::select! {
        biased;
        result = &mut wait => panic!("unexpected result: {result:?}"),
        _ = std::future::ready(()) => {}
    }
    session.submit(first).unwrap();
    session
        .revise_answer(session.session_id(), turn, 0, None)
        .unwrap();
    assert!(session.snapshot().response.is_none());
    tokio::select! {
        biased;
        result = &mut wait => panic!("withdrawn answer returned: {result:?}"),
        _ = std::future::ready(()) => {}
    }
    let mut second = request(turn, vec![]);
    second.note = "replacement".into();
    session.submit_with_image(second, None, 1, false).unwrap();
    assert!(
        matches!(wait.await, Ok(WaitResponse::Submitted { note, .. }) if note == "replacement")
    );
    assert!(
        session
            .revise_answer(session.session_id(), turn, 1, None)
            .is_err()
    );
}

#[tokio::test]
async fn wait_for_response_resolves_when_user_submits() {
    let manager = SessionManager::new();
    let screen = sample_screen("Turn 1");
    let turn_id = manager.present(screen.clone()).unwrap();

    let waiter_mgr = manager.clone();
    let waiter = tokio::spawn(async move { waiter_mgr.wait_for_response(turn_id).await });

    let mut answers = BTreeMap::new();
    answers.insert("q1".to_string(), "A".into());
    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers,
            note: "Looks good".to_string(),
        })
        .unwrap();

    let response = tokio::time::timeout(Duration::from_secs(3), waiter)
        .await
        .expect("waiter timed out")
        .unwrap()
        .unwrap();
    assert_eq!(
        response,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "Turn 1".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Pick one".to_string(),
                answer: "A".into(),
            }],
            note: "Looks good".to_string(),
            image_path: None,
        }
    );

    assert_eq!(
        manager.snapshot(),
        SessionSnapshot {
            answer_revision: 0,
            withdrawn: None,
            updated_from: None,
            answer_delivered: true,
            progress: None,
            response: Some(UserResponse {
                corrections: vec![],
                title: "Turn 1".into(),
                answers: vec![AnsweredQuestion {
                    rating: None,
                    id: "q1".into(),
                    text: "Pick one".into(),
                    answer: "A".into(),
                }],
                note: "Looks good".into(),
                image_path: None,
                drawings: vec![],
                page_drawing: None,
            }),
            threads: vec![],
            session_id: manager.session_id().to_string(),
            status: SessionStatus::Submitted,
            turn_id: 1,
            screen: Some(screen),
        }
    );
}

#[tokio::test]
async fn wait_for_response_returns_immediately_if_already_submitted() {
    let manager = SessionManager::new();
    let turn_id = manager.present(sample_screen("Fast User")).unwrap();
    let mut answers = BTreeMap::new();
    answers.insert("q1".to_string(), "B".into());
    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers,
            note: "Already submitted".to_string(),
        })
        .unwrap();

    assert!(!manager.snapshot().answer_delivered);
    let sid = manager.session_id();
    assert!(manager.progress(sid, turn_id, "early").is_err());
    let mut events = manager.subscribe();
    let res1 = tokio::time::timeout(Duration::from_secs(1), manager.wait_for_response(turn_id))
        .await
        .expect("should resolve immediately")
        .unwrap();
    assert_eq!(
        res1,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "Fast User".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Pick one".to_string(),
                answer: "B".into(),
            }],
            note: "Already submitted".to_string(),
            image_path: None,
        }
    );

    assert!(events.has_changed().unwrap());
    assert!(events.borrow_and_update().answer_delivered);
    let res2 = tokio::time::timeout(Duration::from_secs(1), manager.wait_for_response(turn_id))
        .await
        .expect("second wait should also resolve immediately")
        .unwrap();
    assert_eq!(res2, res1);
    assert!(!events.has_changed().unwrap());
    for invalid in [" ", "a\nb", &"a".repeat(121)] {
        assert!(manager.progress(sid, turn_id, invalid).is_err());
    }
    assert!(manager.progress("other", turn_id, "test").is_err());
    manager.progress(sid, turn_id, "確認中").unwrap();
    assert_eq!(events.borrow().progress.as_deref(), Some("確認中"));
    assert_eq!(
        manager.subscribe().borrow().progress.as_deref(),
        Some("確認中")
    );
    manager.present(sample_screen("Next")).unwrap();
    assert!(manager.progress(sid, turn_id, "late").is_err());
    manager.wait_for_response(turn_id).await.unwrap();
    assert_eq!(manager.snapshot().progress, None);
    assert!(!manager.snapshot().answer_delivered);
}

#[tokio::test]
async fn wait_for_response_preserves_submitted_response_after_next_turn_is_presented() {
    let manager = SessionManager::new();
    let turn1 = manager.present(sample_screen("Turn 1")).unwrap();

    let waiter_mgr = manager.clone();
    let active_waiter = tokio::spawn(async move { waiter_mgr.wait_for_response(turn1).await });
    tokio::task::yield_now().await;

    let mut answers1 = BTreeMap::new();
    answers1.insert("q1".to_string(), "A".into());
    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: turn1,
            answers: answers1,
            note: "Turn 1 answer".to_string(),
        })
        .unwrap();

    let turn2 = manager.present(sample_screen("Turn 2")).unwrap();
    assert_eq!(turn2, 2);

    let expected1 = WaitResponse::Submitted {
        corrections: vec![],
        drawings: vec![],
        page_drawing: None,
        turn_id: turn1,
        title: "Turn 1".to_string(),
        answers: vec![AnsweredQuestion {
            rating: None,
            id: "q1".to_string(),
            text: "Pick one".to_string(),
            answer: "A".into(),
        }],
        note: "Turn 1 answer".to_string(),
        image_path: None,
    };

    let active_res = tokio::time::timeout(Duration::from_secs(3), active_waiter)
        .await
        .expect("active waiter timed out")
        .unwrap()
        .unwrap();
    assert_eq!(active_res, expected1);

    let late_res = tokio::time::timeout(Duration::from_secs(1), manager.wait_for_response(turn1))
        .await
        .expect("late waiter timed out")
        .unwrap();
    assert_eq!(late_res, expected1);

    manager
        .submit(RespondRequest {
            session_id: String::new(),
            turn_id: turn2,
            answers: BTreeMap::new(),
            note: "Turn 2 answer".into(),
            drawings: vec![],
            page_drawing: None,
        })
        .unwrap();
    manager.close(CloseReason::UserEnded);
    assert_eq!(manager.wait_for_response(turn1).await.unwrap(), expected1);
    assert!(manager.has_uncollected_closed_turn());
    assert!(matches!(
        manager.wait_for_response(turn2).await.unwrap(),
        WaitResponse::Submitted { .. }
    ));
    assert!(!manager.has_uncollected_closed_turn());
}

#[tokio::test]
async fn wait_for_response_errors_when_turn_is_superseded_or_mismatched_or_idle() {
    let manager = SessionManager::new();

    assert_eq!(
        manager.wait_for_response(0).await.unwrap_err(),
        WaitError::NotAwaitingInput
    );
    assert_eq!(
        manager.wait_for_response(1).await.unwrap_err(),
        WaitError::TurnMismatch {
            expected: 0,
            actual: 1,
        }
    );

    let turn1 = manager.present(sample_screen("Turn 1")).unwrap();
    let waiter_mgr = manager.clone();
    let waiter = tokio::spawn(async move { waiter_mgr.wait_for_response(turn1).await });

    tokio::task::yield_now().await;
    let turn2 = manager.present(sample_screen("Turn 2")).unwrap();
    assert_eq!(turn2, 2);

    let err = tokio::time::timeout(Duration::from_secs(3), waiter)
        .await
        .expect("waiter should wake on supersede")
        .unwrap()
        .unwrap_err();
    assert_eq!(
        err,
        WaitError::TurnMismatch {
            expected: 2,
            actual: 1,
        }
    );
}

#[tokio::test]
async fn wait_for_response_errors_when_turn_is_aborted_to_idle() {
    let manager = SessionManager::new();
    let turn1 = manager.present(sample_screen("Unopened")).unwrap();
    let waiter_mgr = manager.clone();
    let waiter = tokio::spawn(async move { waiter_mgr.wait_for_response(turn1).await });

    tokio::task::yield_now().await;
    assert!(manager.abort_unopened_turn(turn1));

    let err = tokio::time::timeout(Duration::from_secs(3), waiter)
        .await
        .expect("waiter should wake on abort")
        .unwrap()
        .unwrap_err();
    assert_eq!(err, WaitError::NotAwaitingInput);
}

#[tokio::test]
async fn close_after_submit_preserves_submitted_response_for_waiter() {
    let manager = SessionManager::new();
    let turn1 = manager
        .present(sample_screen("Answered Before Close"))
        .unwrap();
    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: turn1,
            answers: BTreeMap::from([("q1".to_string(), "A".into())]),
            note: "Submitted first".to_string(),
        })
        .unwrap();

    assert!(manager.close(CloseReason::TabClosed));
    assert!(!manager.snapshot().answer_delivered);
    let res = manager.wait_for_response(turn1).await.unwrap();
    assert!(manager.snapshot().answer_delivered);
    assert!(
        manager
            .progress(manager.session_id(), turn1, "late")
            .is_err()
    );
    assert_eq!(
        res,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id: turn1,
            title: "Answered Before Close".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Pick one".to_string(),
                answer: "A".into(),
            }],
            note: "Submitted first".to_string(),
            image_path: None,
        }
    );
}
