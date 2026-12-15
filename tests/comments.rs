use rikaito::{model::*, session::SessionManager};

#[tokio::test]
async fn annotations_remain_independent_until_answered() {
    let session = SessionManager::new();
    let turn_id = session
        .present(ScreenPayload {
            title: "説明".into(),
            sections: vec![],
            body_html: Some("Alpha Beta".into()),
            questions: vec![],
        })
        .unwrap();
    for (start, quote) in [(0, "Alpha"), (6, "Beta")] {
        session
            .comment(CommentRequest {
                session_id: session.session_id().into(),
                turn_id,
                start,
                end: start + quote.len(),
                quote: quote.into(),
                revision: 0,
                message: "ここを詳しく".into(),
                drawing: None,
                page_drawing: None,
            })
            .unwrap();
    }
    for (start, quote) in [(0, "Alpha"), (6, "Beta")] {
        let WaitResponse::Comment { thread, .. } =
            session.wait_for_response(turn_id).await.unwrap()
        else {
            panic!()
        };
        assert_eq!(thread.quote, quote);
        let req = CommentRequest {
            session_id: session.session_id().into(),
            turn_id,
            start,
            end: start + quote.len(),
            quote: quote.into(),
            revision: 1,
            message: "説明です".into(),
            drawing: None,
            page_drawing: None,
        };
        session.reply(req.clone()).unwrap();
        session.reply(req).unwrap();
    }
    let followup = CommentRequest {
        session_id: session.session_id().into(),
        turn_id,
        start: 0,
        end: 5,
        quote: "Alpha".into(),
        revision: 2,
        message: "具体例は？".into(),
        drawing: None,
        page_drawing: None,
    };
    session.comment(followup.clone()).unwrap();
    session.comment(followup.clone()).unwrap();
    let WaitResponse::Comment {
        thread, revision, ..
    } = session.wait_for_response(turn_id).await.unwrap()
    else {
        panic!("expected follow-up")
    };
    assert_eq!(revision, 3);
    assert_eq!(thread.messages, ["ここを詳しく", "説明です", "具体例は？"]);
    assert!(
        session
            .comment(CommentRequest {
                message: "別の質問".into(),
                ..followup
            })
            .is_err()
    );
    assert_eq!(session.snapshot().threads.len(), 2);
    assert_eq!(session.snapshot().status, SessionStatus::AwaitingInput);
}
