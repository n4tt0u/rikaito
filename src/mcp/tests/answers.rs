use super::*;

#[tokio::test]
async fn presentation_requires_collecting_all_corrections() {
    let server = RikaitoMcp::new(Arc::new(|_| Ok(())));
    server
        .present_screen(sample_screen("Review"))
        .await
        .unwrap();
    let (session, _) = server.active_session().await.unwrap();
    session
        .submit(serde_json::from_value(serde_json::json!({"turn_id":1,"note":"original"})).unwrap())
        .unwrap();
    session.wait_for_response(1).await.unwrap();
    for correction in ["first", "second"] {
        session
            .revise_answer(session.session_id(), 1, 0, Some(correction.into()))
            .unwrap();
    }
    let err = server
        .present_screen(sample_screen("Next"))
        .await
        .unwrap_err();
    assert!(err.message.contains("same wait"));
    assert_eq!(session.snapshot().turn_id, 1);
    let answer = serde_json::json!(session.wait_for_response(1).await.unwrap());
    assert_eq!(
        answer["corrections"],
        serde_json::json!(["first", "second"])
    );
    server.present_screen(sample_screen("Next")).await.unwrap();
    server.close_session().await.unwrap();
}

#[tokio::test]
async fn progress_only_updates_the_live_answered_turn() {
    let server = RikaitoMcp::new(Arc::new(|_| Ok(())));
    server
        .present_screen(sample_screen("Review"))
        .await
        .unwrap();
    let (session, _) = server.active_session().await.unwrap();
    let update = |message: &str| {
        Parameters(ProgressRequest {
            session_id: session.session_id().into(),
            turn_id: 1,
            message: message.into(),
        })
    };
    session
        .submit(crate::model::RespondRequest {
            session_id: session.session_id().into(),
            turn_id: 1,
            answers: Default::default(),
            note: "Done".into(),
            drawings: vec![],
            page_drawing: None,
        })
        .unwrap();
    let answer = session.wait_for_response(1).await.unwrap();
    for message in ["調査中", "確認中"] {
        server.rikaito_progress(update(message)).await.unwrap();
        assert_eq!(session.snapshot().progress.as_deref(), Some(message));
    }
    assert_eq!(session.wait_for_response(1).await.unwrap(), answer);
    server.close_session().await.unwrap();
    assert!(session.snapshot().progress.is_none());
    assert!(server.rikaito_progress(update("late")).await.is_err());
}

#[tokio::test]
async fn closed_reply_recovers_the_submitted_form_after_comment_wait() {
    use crate::model::{CommentRequest, RespondRequest, WaitResponse};
    let server = RikaitoMcp::new(Arc::new(|_| Ok(())));
    server
        .present_screen(sample_screen("Review"))
        .await
        .unwrap();
    let (session, _) = server.active_session().await.unwrap();
    let mut req = CommentRequest {
        session_id: session.session_id().into(),
        turn_id: 1,
        start: 0,
        end: 7,
        quote: "Summary".into(),
        revision: 0,
        message: "Explain".into(),
        drawing: None,
        page_drawing: None,
    };
    session.comment(req.clone()).unwrap();
    assert!(matches!(
        session.wait_for_response(1).await.unwrap(),
        WaitResponse::Comment { .. }
    ));
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: req.session_id.clone(),
            turn_id: 1,
            answers: Default::default(),
            note: "Final answer".into(),
        })
        .unwrap();
    assert!(!session.snapshot().answer_delivered);
    session.close(CloseReason::UserEnded);
    assert!(session.has_uncollected_closed_turn());
    server.state.lock().await.take_closed_active(true);
    req.revision = 1;
    req.message = "Explanation".into();
    let result = server.rikaito_reply(Parameters(req)).await.unwrap();
    let payload: serde_json::Value =
        serde_json::from_str(&result.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(payload["status"], "closed");
    assert_eq!(payload["reason"], "user_ended");
    assert_eq!(payload["submitted"]["note"], "Final answer");
}

#[tokio::test]
async fn section_update_requires_collected_submission_and_rejects_replays() {
    use crate::model::{CommentRequest, DrawShape, PageDrawing};
    let tmp = TempDir::new("sections");
    let server = RikaitoMcp::new(Arc::new(|_| Ok(()))).with_persistence(tmp.path().to_owned(), 30);
    let screen = |ids: &[&str]| {
        serde_json::from_value::<ScreenPayload>(serde_json::json!({
                "title": "Review",
                "sections": ids.iter().map(|id| serde_json::json!({"id": id, "html": id})).collect::<Vec<_>>()
            })).unwrap()
    };
    for ids in [["a", "a"], ["a", " "], ["a", " b"]] {
        assert!(server.present_screen(screen(&ids)).await.is_err());
    }
    server
        .present_screen(screen(&["before", "middle", "after"]))
        .await
        .unwrap();
    let (session, _) = server.active_session().await.unwrap();
    for (start, quote) in [(0, "before"), (12, "after")] {
        let mut req = CommentRequest {
            session_id: session.session_id().into(),
            turn_id: 1,
            start,
            end: start + quote.len(),
            quote: quote.into(),
            revision: 0,
            message: "Why?".into(),
            drawing: None,
            page_drawing: None,
        };
        session.comment(req.clone()).unwrap();
        req.revision = 1;
        req.message = "Because".into();
        session.reply(req).unwrap();
    }
    let update = |id: &str| {
        server.rikaito_update_section(Parameters(crate::model::SectionUpdate {
            session_id: session.session_id().into(),
            turn_id: 1,
            section_id: id.into(),
            html: "expanded".into(),
        }))
    };
    assert!(update("middle").await.is_err());
    session
        .submit(crate::model::RespondRequest {
            session_id: session.session_id().into(),
            turn_id: 1,
            answers: Default::default(),
            note: "more".into(),
            drawings: vec![],
            page_drawing: Some(PageDrawing {
                shapes: vec![DrawShape::Line {
                    from: (0.1, 0.1),
                    to: (0.5, 0.5),
                }],
                ref_width: 600.,
                ref_height: 1200.,
            }),
        })
        .unwrap();
    assert!(update("middle").await.is_err());
    session.wait_for_response(1).await.unwrap();
    assert!(update("unknown").await.is_err());
    session
        .revise_answer(session.session_id(), 1, 0, Some("correction".into()))
        .unwrap();
    assert!(
        update("middle")
            .await
            .unwrap_err()
            .message
            .contains("same wait")
    );
    assert_eq!(session.snapshot().turn_id, 1);
    let original = session.wait_for_response(1).await.unwrap();
    let result = update("middle").await.unwrap();
    let response: PresentResponse =
        serde_json::from_str(&result.content[0].as_text().unwrap().text).unwrap();
    assert_eq!(response.turn_id, 2);
    let snapshot = session.snapshot();
    assert_eq!(snapshot.updated_from, Some(1));
    assert!(snapshot.threads.is_empty() && snapshot.response.is_none());
    let body = snapshot.screen.unwrap().sections;
    assert_eq!(
        body.iter().map(|s| s.html.as_str()).collect::<Vec<_>>(),
        ["before", "expanded", "after"]
    );
    assert!(update("middle").await.is_err());
    assert_eq!(session.wait_for_response(1).await.unwrap(), original);
    server.persistence.as_ref().unwrap().writer.flush();
    let record = store::load_record(&tmp.path().join("sessions"), session.session_id()).unwrap();
    let [old, new] = record.turns.as_slice() else {
        panic!("expected two turns")
    };
    assert_eq!(old.screen.as_ref().unwrap().sections[1].html, "middle");
    assert_eq!(old.threads.len(), 2);
    assert!(old.response.as_ref().unwrap().page_drawing.is_some());
    assert_eq!(new.screen.as_ref().unwrap().sections, body);
    assert!(new.threads.is_empty() && new.response.is_none());
}
