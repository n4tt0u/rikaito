use super::*;
use crate::store::SessionMeta;

fn collect_tree_snapshot(
    root: &std::path::Path,
    base: &std::path::Path,
    out: &mut BTreeMap<PathBuf, Vec<u8>>,
) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let rel = path.strip_prefix(base).unwrap().to_path_buf();
        if path.is_dir() {
            collect_tree_snapshot(&path, base, out);
        } else if path.is_file() {
            out.insert(rel, std::fs::read(&path).unwrap());
        }
    }
}

fn sample_meta(
    record_id: &str,
    updated_at: i64,
    turn_id: u64,
    turn_count: u64,
    status: SessionStatus,
    close_reason: Option<CloseReason>,
) -> SessionMeta {
    SessionMeta {
        version: crate::store::META_VERSION,
        record_id: record_id.to_string(),
        session_id: format!("{record_id}-sid"),
        created_at: 1_000,
        updated_at,
        status,
        close_reason,
        turn_id,
        title: Some(format!("Title {record_id}")),
        turn_count,
        last_close_reason: None,
    }
}

fn sample_turn_record(turn_id: u64, title: Option<&str>, with_response: bool) -> TurnRecord {
    TurnRecord {
        turn_id,
        screen: title.map(sample_screen),
        threads: vec![crate::model::CommentThread {
            page_drawing: None,
            start: 0,
            end: 4,
            quote: "Diag".to_string(),
            messages: vec!["Why?".to_string(), "Because.".to_string()],
            drawing: None,
        }],
        response: if with_response {
            Some(crate::model::UserResponse {
                corrections: vec![],
                page_drawing: None,
                title: title.unwrap_or("").to_string(),
                answers: vec![AnsweredQuestion {
                    rating: None,
                    id: "q1".to_string(),
                    text: "Which option?".to_string(),
                    answer: "A".into(),
                }],
                note: "Approved".to_string(),
                image_path: None,
                drawings: Vec::new(),
            })
        } else {
            None
        },
    }
}

#[tokio::test]
async fn history_image_requires_an_unexpired_matching_reply() {
    use base64::prelude::*;
    let tmp = ServerTempDir::new("history-image");
    let root = tmp.path().join("Sessions");
    std::fs::create_dir(&root).unwrap();
    let writer = StoreWriter::new(root.clone());
    let png = BASE64_STANDARD.decode(TEST_PNG).unwrap();
    let now = store::now_ms();
    for id in ["valid", "expired", "none", "wrong", "missing"] {
        let updated = if id == "expired" {
            now - 31 * store::MS_PER_DAY as i64
        } else {
            now
        };
        let meta = sample_meta(id, updated, 1, 1, SessionStatus::Submitted, None);
        let mut turn = sample_turn_record(1, Some("Image"), true);
        std::fs::create_dir(root.join(id)).unwrap();
        let path = writer.save_image(id, 1, &png).unwrap();
        turn.response.as_mut().unwrap().image_path = match id {
            "none" => None,
            "wrong" => Some(root.join("valid/reply-1.png")),
            _ => Some(path.clone()),
        };
        if id == "missing" {
            std::fs::remove_file(path).unwrap();
        }
        writer.write_turn(&meta, &turn);
    }
    writer.save_image("valid", 2, &png).unwrap();
    writer.flush();
    let alias = tmp.path().join("sessions");
    if alias.is_dir() {
        assert_eq!(
            store::load_reply_image(&alias, "valid", 1, 30),
            Some(png.clone())
        );
    }
    let history = HistoryStore {
        sessions_root: root,
        ttl_days: 30,
        writer: None,
    };
    for app in [
        build_history_router(history.clone(), vec![]),
        build_router_with_history(SessionManager::new(), Some(history)),
    ] {
        for (id, turn) in [
            ("valid", 1),
            ("valid", 2),
            ("expired", 1),
            ("none", 1),
            ("wrong", 1),
            ("missing", 1),
            ("unknown", 1),
        ] {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/sessions/{id}/turns/{turn}/image"))
                        .header(header::HOST, "127.0.0.1")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            if id == "valid" && turn == 1 {
                assert_eq!(res.status(), StatusCode::OK);
                assert_eq!(res.headers()[header::CONTENT_TYPE], "image/png");
                assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
                assert_eq!(read_body_bytes(res).await, png);
            } else {
                assert_eq!(res.status(), StatusCode::NOT_FOUND, "{id}/{turn}");
            }
        }
    }
}

#[tokio::test]
async fn favorites_follow_the_store_and_only_live_servers_can_write() {
    async fn change(app: &Router, id: &str, favorite: bool) -> StatusCode {
        app.clone()
            .oneshot(
                Request::post(format!("/api/favorites/{id}"))
                    .header(header::HOST, "localhost:8001")
                    .header(header::ORIGIN, "http://localhost:8001")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({"favorite":favorite}).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
            .status()
    }
    async fn list(app: &Router) -> Value {
        let res = app
            .clone()
            .oneshot(
                Request::get("/api/sessions")
                    .header(header::HOST, "localhost:8002")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        serde_json::from_slice(&read_body_bytes(res).await).unwrap()
    }
    let tmp = ServerTempDir::new("favorites");
    let now = store::now_ms();
    let setup = |name: &str| {
        let sessions_root = tmp.path().join(name);
        let writer = StoreWriter::new(sessions_root.clone());
        for (id, time) in [
            ("new", now),
            ("old", now - 1000),
            ("expired", now - 2 * store::MS_PER_DAY as i64),
        ] {
            writer.write_turn(
                &sample_meta(id, time, 1, 1, SessionStatus::Submitted, None),
                &sample_turn_record(1, None, true),
            );
        }
        writer.flush();
        HistoryStore {
            sessions_root,
            ttl_days: 1,
            writer: Some(writer),
        }
    };
    let history = setup("one");
    let live = |h| build_router_with_history(SessionManager::new(), Some(h));
    let a = live(history.clone());
    let before = list(&a).await;
    assert_eq!(before["can_edit_favorites"], true);
    assert_eq!(change(&a, "old", true).await, StatusCode::NO_CONTENT);
    let ro = build_history_router(
        HistoryStore {
            writer: None,
            ..history.clone()
        },
        vec![],
    );
    assert_eq!(change(&ro, "old", false).await, StatusCode::NOT_FOUND);
    let saved = list(&ro).await;
    assert_eq!(saved["can_edit_favorites"], false);
    let mut expected = before["sessions"].clone();
    expected[1]["favorite"] = json!(true);
    assert_eq!(saved["sessions"], expected);
    assert_eq!(list(&live(setup("two"))).await, before);
    let b = live(history.clone());
    assert_eq!(list(&b).await["sessions"], expected);
    assert_eq!(change(&b, "old", false).await, StatusCode::NO_CONTENT);
    assert_eq!(list(&a).await, before);
    for id in ["expired", "bad.id", "missing"] {
        assert_eq!(change(&a, id, true).await, StatusCode::NOT_FOUND);
    }
    assert_eq!(
        change(&build_router(SessionManager::new()), "old", true).await,
        StatusCode::NOT_FOUND
    );
    std::fs::create_dir(history.sessions_root.join("old/favorite")).unwrap();
    assert_eq!(
        change(&a, "old", true).await,
        StatusCode::INTERNAL_SERVER_ERROR
    );
}

#[tokio::test]
async fn history_api_returns_404_when_persistence_is_disabled() {
    let app = build_router(SessionManager::new());

    for uri in ["/api/sessions", "/api/sessions/rec-1"] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .header(header::HOST, "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "uri {uri}");
    }
}

#[tokio::test]
async fn history_api_lists_unexpired_sessions_sorted_and_excludes_expired_and_extra_fields() {
    use std::collections::BTreeSet;

    let tmp = ServerTempDir::new("history-list");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());

    let now = store::now_ms();
    let ttl_days = 30;
    let expired_ts = now.saturating_sub(31 * store::MS_PER_DAY as i64);

    writer.write_turn(
        &sample_meta(
            "rec-expired",
            expired_ts,
            1,
            1,
            SessionStatus::Closed,
            Some(CloseReason::TabClosed),
        ),
        &sample_turn_record(1, Some("Expired"), false),
    );
    writer.write_turn(
        &sample_meta(
            "rec-older",
            now.saturating_sub(5_000),
            1,
            1,
            SessionStatus::Closed,
            Some(CloseReason::AiClosed),
        ),
        &sample_turn_record(1, Some("Older"), true),
    );
    writer.write_turn(
        &sample_meta(
            "rec-a",
            now.saturating_sub(1_000),
            1,
            1,
            SessionStatus::AwaitingInput,
            None,
        ),
        &sample_turn_record(1, Some("Tie A"), false),
    );
    writer.write_turn(
        &sample_meta(
            "rec-b",
            now.saturating_sub(1_000),
            2,
            2,
            SessionStatus::Submitted,
            None,
        ),
        &sample_turn_record(2, Some("Tie B"), true),
    );
    // Intentionally do NOT call writer.flush() here; the handler must flush before reading.

    let app = build_router_with_history(
        SessionManager::new(),
        Some(HistoryStore {
            sessions_root,
            ttl_days,
            writer: Some(writer),
        }),
    );

    let res = app
        .oneshot(
            Request::builder()
                .uri("/api/sessions")
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let body: Value = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    let sessions = body["sessions"].as_array().unwrap();
    let ids: Vec<&str> = sessions
        .iter()
        .map(|item| item["record_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["rec-b", "rec-a", "rec-older"]);

    let expected_keys: BTreeSet<&str> = [
        "record_id",
        "session_id",
        "title",
        "status",
        "close_reason",
        "updated_at",
        "turn_count",
        "favorite",
    ]
    .into_iter()
    .collect();
    for item in sessions {
        let keys: BTreeSet<&str> = item
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, expected_keys);
    }
    assert_eq!(sessions[0]["session_id"], "rec-b-sid");
    assert_eq!(sessions[0]["title"], "Title rec-b");
    assert_eq!(sessions[0]["status"], "submitted");
    assert!(sessions[0]["close_reason"].is_null());
    assert_eq!(sessions[0]["turn_count"], 2);
    assert_eq!(sessions[2]["close_reason"], "ai_closed");
}

#[tokio::test]
async fn history_api_detail_returns_turns_and_rejects_invalid_missing_or_expired_ids() {
    use std::collections::BTreeSet;

    let tmp = ServerTempDir::new("history-detail");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());

    let now = store::now_ms();
    let ttl_days = 30;
    let expired_ts = now.saturating_sub(31 * store::MS_PER_DAY as i64);

    let meta_turn1 = sample_meta(
        "rec_1-ok",
        now.saturating_sub(2_000),
        1,
        1,
        SessionStatus::Submitted,
        None,
    );
    writer.write_turn(&meta_turn1, &sample_turn_record(1, Some("Turn 1"), true));

    let meta_turn2 = sample_meta(
        "rec_1-ok",
        now.saturating_sub(1_000),
        2,
        2,
        SessionStatus::Idle,
        None,
    );
    writer.write_turn(&meta_turn2, &sample_turn_record(2, None, false));

    writer.write_turn(
        &sample_meta(
            "rec-expired",
            expired_ts,
            1,
            1,
            SessionStatus::Closed,
            Some(CloseReason::IdleTimeout),
        ),
        &sample_turn_record(1, Some("Expired"), false),
    );

    let app = build_router_with_history(
        SessionManager::new(),
        Some(HistoryStore {
            sessions_root,
            ttl_days,
            writer: Some(writer),
        }),
    );

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/sessions/rec_1-ok")
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let body: Value = serde_json::from_slice(&read_body_bytes(res).await).unwrap();
    let keys: BTreeSet<&str> = body
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    let expected_keys: BTreeSet<&str> = [
        "record_id",
        "session_id",
        "created_at",
        "updated_at",
        "status",
        "close_reason",
        "turns",
    ]
    .into_iter()
    .collect();
    assert_eq!(keys, expected_keys);
    assert_eq!(body["record_id"], "rec_1-ok");
    assert_eq!(body["session_id"], "rec_1-ok-sid");
    assert_eq!(body["status"], "idle");
    assert!(body["close_reason"].is_null());

    let turns = body["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[0]["turn_id"], 1);
    assert_eq!(turns[0]["screen"]["title"], "Turn 1");
    assert_eq!(turns[0]["response"]["note"], "Approved");
    assert_eq!(turns[1]["turn_id"], 2);
    assert!(turns[1]["screen"].is_null());
    assert!(turns[1]["response"].is_null());

    for bad_uri in [
        "/api/sessions/bad.id",
        "/api/sessions/bad$id",
        "/api/sessions/a%20b",
        "/api/sessions/does-not-exist",
        "/api/sessions/rec-expired",
    ] {
        let err_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(bad_uri)
                    .header(header::HOST, "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(err_res.status(), StatusCode::NOT_FOUND, "uri {bad_uri}");
    }
}

#[tokio::test]
async fn serve_history_router_exposes_only_history_routes_without_post_or_live_ui() {
    let tmp = ServerTempDir::new("serve-history-routes");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());

    let now = store::now_ms();
    writer.write_turn(
        &sample_meta(
            "rec-live",
            now.saturating_sub(1_000),
            1,
            1,
            SessionStatus::Closed,
            Some(CloseReason::UserEnded),
        ),
        &sample_turn_record(1, Some("Saved"), true),
    );
    writer.flush();

    let app = build_history_router(
        HistoryStore {
            sessions_root,
            ttl_days: 30,
            writer: None,
        },
        vec!["history.local".to_string()],
    );

    // Live UI and live API routes must not exist
    for missing_uri in [
        "/",
        "/app.js",
        "/comments.js",
        "/draw.js",
        "/api/events",
        "/api/wait",
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(missing_uri)
                    .header(header::HOST, "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "uri {missing_uri}");
    }

    // POST routes must not exist (404 or 405)
    for (post_uri, expected_statuses) in [
        (
            "/api/sessions",
            &[StatusCode::METHOD_NOT_ALLOWED, StatusCode::NOT_FOUND][..],
        ),
        ("/api/respond", &[StatusCode::NOT_FOUND][..]),
        ("/api/close", &[StatusCode::NOT_FOUND][..]),
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(post_uri)
                    .header(header::HOST, "127.0.0.1")
                    .header(header::ORIGIN, "http://127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            expected_statuses.contains(&res.status()),
            "unexpected POST status {} for {post_uri}",
            res.status()
        );
    }

    // Guard enforces Host allowlist
    let evil = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/sessions")
                .header(header::HOST, "evil.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evil.status(), StatusCode::FORBIDDEN);

    let allowed_extra = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/sessions")
                .header(header::HOST, "history.local:8080")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(allowed_extra.status(), StatusCode::OK);

    // History static assets and API routes respond
    for ok_uri in [
        "/style.css",
        "/theme.js",
        "/charts.js",
        "/api/sessions",
        "/api/sessions/rec-live",
    ] {
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(ok_uri)
                    .header(header::HOST, "127.0.0.1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK, "uri {ok_uri}");
    }
}

#[tokio::test]
async fn serve_history_router_is_strictly_read_only_on_sessions_directory() {
    let tmp = ServerTempDir::new("serve-history-readonly");
    let sessions_root = tmp.path().join("sessions");
    let writer = StoreWriter::new(sessions_root.clone());

    let now = store::now_ms();
    let ttl_days = 30;
    let expired_ts = now.saturating_sub(31 * store::MS_PER_DAY as i64);

    writer.write_turn(
        &sample_meta(
            "rec-valid",
            now.saturating_sub(1_000),
            1,
            1,
            SessionStatus::Closed,
            Some(CloseReason::UserEnded),
        ),
        &sample_turn_record(1, Some("Valid"), true),
    );
    writer.write_turn(
        &sample_meta(
            "rec-expired",
            expired_ts,
            1,
            1,
            SessionStatus::Closed,
            Some(CloseReason::AiClosed),
        ),
        &sample_turn_record(1, Some("Expired"), false),
    );
    writer.flush();

    let mut before = BTreeMap::new();
    collect_tree_snapshot(&sessions_root, &sessions_root, &mut before);
    assert_eq!(before.len(), 4);

    let app = build_history_router(
        HistoryStore {
            sessions_root: sessions_root.clone(),
            ttl_days,
            writer: None,
        },
        Vec::new(),
    );

    let list_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/sessions")
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(list_res.status(), StatusCode::OK);
    let list_json: Value = serde_json::from_slice(&read_body_bytes(list_res).await).unwrap();
    assert_eq!(list_json["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(list_json["sessions"][0]["record_id"], "rec-valid");

    let valid_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/sessions/rec-valid")
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(valid_res.status(), StatusCode::OK);

    let expired_res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/sessions/rec-expired")
                .header(header::HOST, "127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(expired_res.status(), StatusCode::NOT_FOUND);

    let post_res = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/sessions")
                .header(header::HOST, "127.0.0.1")
                .header(header::ORIGIN, "http://127.0.0.1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(post_res.status(), StatusCode::METHOD_NOT_ALLOWED);

    let mut after = BTreeMap::new();
    collect_tree_snapshot(&sessions_root, &sessions_root, &mut after);
    assert_eq!(
        after, before,
        "serve-history must never create, modify, or sweep files on disk"
    );
}
