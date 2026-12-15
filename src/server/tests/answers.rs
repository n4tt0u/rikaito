use super::*;

fn screenshot_request(session: &SessionManager, turn: u64, image: Option<&str>) -> Request<Body> {
    let body = json!({
        "turn_id": turn,
        "session_id": session.session_id(),
        "note": "確認",
        "image_png": image,
    });
    Request::post("/api/respond")
        .header(header::HOST, "localhost")
        .header("X-Rikaito-Request", "1")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn answer_revision_rejects_stale_tabs_and_preserves_corrections() {
    let session = SessionManager::new();
    let turn = session.present(sample_screen("Review")).unwrap();
    let app = build_router(session.clone());
    let post = |path: &str, revision: u64| {
        let body = json!({"turn_id":turn,"session_id":session.session_id(),
                "answer_revision":revision, "note":format!("answer {revision}"), "correction":"change"});
        app.clone().oneshot(
            Request::post(path)
                .header(header::HOST, "localhost")
                .header("X-Rikaito-Request", "1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };
    for (path, revision, status) in [
        ("/api/respond", 0, 200),
        ("/api/correct", 0, 409),
        ("/api/withdraw", 0, 200),
        ("/api/respond", 0, 409),
        ("/api/respond", 1, 200),
        ("/api/withdraw", 0, 409),
    ] {
        assert_eq!(
            post(path, revision).await.unwrap().status(),
            status,
            "{path}"
        );
    }
    let original = session.wait_for_response(turn).await.unwrap();
    assert_eq!(json!(original)["note"], "answer 1");
    assert_eq!(post("/api/withdraw", 1).await.unwrap().status(), 409);
    assert_eq!(post("/api/correct", 1).await.unwrap().status(), 200);
    assert!(session.present(sample_screen("too soon")).is_err());
    let corrected = json!(session.wait_for_response(turn).await.unwrap());
    assert!(session.present(sample_screen("ready")).is_ok());
    assert_eq!(corrected["note"], "answer 1");
    assert_eq!(corrected["corrections"], json!(["change"]));
}

#[tokio::test]
async fn screenshot_without_storage_can_be_removed_and_retried() {
    let session = SessionManager::new();
    let turn = session.present(sample_screen("Image")).unwrap();
    let app = build_router(session.clone());
    for (image, status) in [
        (Some(TEST_PNG), StatusCode::INTERNAL_SERVER_ERROR),
        (None, StatusCode::OK),
    ] {
        let res = app
            .clone()
            .oneshot(screenshot_request(&session, turn, image))
            .await
            .unwrap();
        assert_eq!(res.status(), status);
    }
    let result = serde_json::to_value(session.wait_for_response(turn).await.unwrap()).unwrap();
    assert_eq!(result["note"], "確認");
    assert!(result.get("image_path").is_none());
}

#[tokio::test]
async fn screenshot_is_validated_before_submit_and_expires_with_record() {
    use base64::prelude::*;
    let tmp = ServerTempDir::new("image");
    let writer = StoreWriter::new(tmp.path().to_owned());
    let session = SessionManager::with_store(None, writer.clone());
    let turn = session.present(sample_screen("Image")).unwrap();
    let app = build_router(session.clone());
    let post = |image: &str| {
        app.clone()
            .oneshot(screenshot_request(&session, turn, Some(image)))
    };
    let mut wide = Vec::new();
    png::Encoder::new(&mut wide, 8193, 1)
        .write_header()
        .unwrap()
        .write_image_data(&[0; 8193])
        .unwrap();
    for bad in [
        "bm90IHBuZw==",
        &TEST_PNG[..60],
        &BASE64_STANDARD.encode(wide),
        &"A".repeat(8 * 1024 * 1024 + 4),
    ] {
        assert_eq!(post(bad).await.unwrap().status(), StatusCode::BAD_REQUEST);
    }
    assert_eq!(post(TEST_PNG).await.unwrap().status(), StatusCode::OK);
    let result = serde_json::to_value(session.wait_for_response(turn).await.unwrap()).unwrap();
    assert_eq!(result["note"], "確認");
    assert!(!result.to_string().contains(TEST_PNG));
    let path = std::path::PathBuf::from(result["image_path"].as_str().unwrap());
    assert!(path.is_absolute());
    assert_eq!(
        BASE64_STANDARD.encode(std::fs::read(&path).unwrap()),
        TEST_PNG
    );
    drop(app);
    drop(session);
    writer.flush();
    store::sweep_expired(tmp.path(), 1, store::now_ms() + 90_000_000, None);
    assert!(!path.exists());
}

#[tokio::test]
async fn api_respond_returns_200_on_valid_turn_and_409_on_conflicts() {
    let session = SessionManager::new();
    let app = build_router(session.clone());

    let sid = session.session_id().to_string();
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/respond")
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://127.0.0.1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "session_id": sid,
                        "turn_id": 0,
                        "answers": {},
                        "note": ""
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    let body: Value = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    assert!(body.get("error").and_then(Value::as_str).is_some());

    let turn_id = session.present(sample_screen("Review")).unwrap();

    // Missing or mismatched session_id must be rejected with 409 Conflict
    let stale_session = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/respond")
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://127.0.0.1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "session_id": "old-session",
                        "turn_id": turn_id,
                        "answers": { "q1": "A" },
                        "note": "wrong session"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale_session.status(), StatusCode::CONFLICT);

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/respond")
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://127.0.0.1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "session_id": sid,
                        "turn_id": turn_id + 1,
                        "answers": { "q1": "A" },
                        "note": "stale"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    let body: Value = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    assert!(body.get("error").and_then(Value::as_str).is_some());

    let res = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/respond")
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://127.0.0.1")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "session_id": sid,
                        "turn_id": turn_id,
                        "answers": { "q1": "B" },
                        "note": "Ship it"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body: Value = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    assert_eq!(body, serde_json::json!({ "ok": true }));
}

#[tokio::test]
async fn api_wait_blocks_until_submit_and_returns_wait_response_json() {
    let session = SessionManager::new();
    let app = build_router(session.clone());
    let turn_id = session.present(sample_screen("Wait Test")).unwrap();

    let wait_task = tokio::spawn({
        let app = app.clone();
        let sid = session.session_id().to_string();
        async move {
            app.oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/wait?turn_id={turn_id}&session_id={sid}"))
                    .header(header::HOST, "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
        }
    });

    tokio::task::yield_now().await;
    let mut answers = BTreeMap::new();
    answers.insert("q1".to_string(), "B".into());
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: session.session_id().to_string(),
            turn_id,
            answers,
            note: "Done via wait".to_string(),
        })
        .unwrap();

    let res = tokio::time::timeout(Duration::from_secs(3), wait_task)
        .await
        .expect("/api/wait timed out")
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let parsed: WaitResponse = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "Wait Test".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Which option?".to_string(),
                answer: "B".into(),
            }],
            note: "Done via wait".to_string(),
            image_path: None,
        }
    );
}

#[tokio::test]
async fn api_wait_returns_immediately_after_submit_and_409_or_400_on_errors() {
    let session = SessionManager::new();
    let app = build_router(session.clone());

    let missing = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/wait")
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::BAD_REQUEST);

    let sid = session.session_id().to_string();
    let mismatch = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/wait?turn_id=99&session_id={sid}"))
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mismatch.status(), StatusCode::CONFLICT);
    let err_body: Value = serde_json::from_slice(&read_body_bytes(mismatch).await).unwrap();
    assert!(err_body.get("error").and_then(Value::as_str).is_some());

    let turn_id = session.present(sample_screen("Already Answered")).unwrap();
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: session.session_id().to_string(),
            turn_id,
            answers: BTreeMap::from([("q1".to_string(), "A".into())]),
            note: "Immediate".to_string(),
        })
        .unwrap();

    let wrong_session = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/api/wait?turn_id={turn_id}&session_id=wrong-session"
                ))
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_session.status(), StatusCode::CONFLICT);

    let res = app
        .oneshot(
            Request::builder()
                .uri(format!("/api/wait?turn_id={turn_id}&session_id={sid}"))
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let parsed: WaitResponse = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "Already Answered".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Which option?".to_string(),
                answer: "A".into(),
            }],
            note: "Immediate".to_string(),
            image_path: None,
        }
    );
}
