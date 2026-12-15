use super::*;

#[tokio::test]
async fn number_answers_validate_and_retry_on_same_turn() {
    use serde_json::json;
    let question = json!({"id":"q","text":"人数","number":{"unit":"人","min":0,"max":100}});
    for bad in [
        json!({"unit":" "}),
        json!({"unit":"円","min":2,"max":1}),
        json!({"unit":"人","max":1000000000000000_i64}),
    ] {
        let screen: ScreenPayload = serde_json::from_value(
            json!({"title":"T","questions":[{"id":"q","text":"?","number":bad}]}),
        )
        .unwrap();
        assert!(screen.validate().is_err());
    }
    for (value, quick) in [
        (Some("0"), None),
        (Some("100"), None),
        (None, None),
        (None, Some("無回答")),
    ] {
        let manager = SessionManager::new();
        let screen: ScreenPayload = serde_json::from_value(
            json!({"title":"T","questions":[question,{"id":"a","text":"Note"}]}),
        )
        .unwrap();
        screen.validate().unwrap();
        let turn_id = manager.present(screen).unwrap();
        let submit = |answer| {
            manager.submit(
                serde_json::from_value(json!({"turn_id":turn_id,"answers":{"q":answer,"a":"ok"}}))
                    .unwrap(),
            )
        };
        assert!(submit(json!("0")).is_err());
        for invalid in [
            "101",
            "-1",
            "1.5",
            "1e1",
            "+1",
            "",
            " 1",
            "0000000000000000",
        ] {
            assert!(submit(json!({"value":invalid,"unit":"人","quick":null})).is_err());
        }
        assert!(submit(json!({"value":"0","unit":"円"})).is_err());
        assert!(submit(json!({"value":"0","unit":"人","quick":"無回答"})).is_err());
        assert!(submit(json!({"value":null,"unit":"人","quick":"x"})).is_err());
        let answer = json!({"value":value,"unit":"人","quick":quick});
        submit(answer.clone()).unwrap();
        let result =
            serde_json::to_value(manager.wait_for_response(turn_id).await.unwrap()).unwrap();
        assert_eq!(result["answers"][0]["answer"], answer);
        assert_eq!(result["answers"][1]["answer"], "ok");
        assert_eq!(
            result["answers"],
            serde_json::to_value(manager.snapshot().response.unwrap().answers).unwrap()
        );
    }
}

#[tokio::test]
async fn rating_preserves_scale_and_rejects_invalid_scores() {
    use serde_json::json;
    let scale = json!({"1":"難しい","5":"簡単"});
    let question = json!({"id":"q","text":"理解度","rating":scale});
    for extra in [
        json!({"ranking":true,"options":["A","B"]}),
        json!({"multiple":true,"options":["A"]}),
        json!({"options":["1"]}),
        json!({"matrix":"m","options":["1"]}),
        json!({"rating":{"1":" ","5":"高"}}),
    ] {
        let mut bad = question.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let screen: ScreenPayload =
            serde_json::from_value(json!({"title":"T","questions":[bad]})).unwrap();
        assert!(screen.validate().is_err());
    }
    let manager = SessionManager::new();
    for value in ["1", "3", "5", "", "詳しく"] {
        let screen: ScreenPayload =
            serde_json::from_value(json!({"title":"T","questions":[question]})).unwrap();
        screen.validate().unwrap();
        let turn_id = manager.present(screen).unwrap();
        let submit = |answer: &str| {
            manager.submit(
                serde_json::from_value(json!({
                    "turn_id":turn_id,"answers":{"q":answer}
                }))
                .unwrap(),
            )
        };
        for bad in ["0", "6", "2.5", "01", "free"] {
            assert_eq!(submit(bad), Err(SubmitError::InvalidAnswer));
        }
        submit(value).unwrap();
        let result =
            serde_json::to_value(manager.wait_for_response(turn_id).await.unwrap()).unwrap();
        let saved = serde_json::to_value(manager.snapshot().response.unwrap()).unwrap();
        assert_eq!(result["answers"], saved["answers"]);
        assert_eq!(
            result["answers"][0],
            json!({"id":"q","text":"理解度","rating":scale,"answer":value})
        );
    }
}

#[tokio::test]
async fn rating_and_other_modes_keep_their_answer_formats_in_one_turn() {
    use serde_json::json;
    let manager = SessionManager::new();
    let screen: ScreenPayload = serde_json::from_value(json!({
        "title":"T","questions":[
            {"id":"r","text":"順位","ranking":true,"options":["A","B"]},
            {"id":"s","text":"評価","rating":{"1":"低","5":"高"}},
            {"id":"m","text":"複数","multiple":true,"options":["A","B"]},
            {"id":"x","text":"一覧","matrix":"plans","options":["採用","保留"]}
        ]
    }))
    .unwrap();
    screen.validate().unwrap();
    let turn_id = manager.present(screen).unwrap();
    let answers = json!({
        "r":{"selected":["B","A"],"supplement":"","quick":null},
        "s":"1",
        "m":{"selected":["B"],"supplement":"","quick":null},
        "x":"採用"
    });
    manager
        .submit(serde_json::from_value(json!({"turn_id":turn_id,"answers":answers})).unwrap())
        .unwrap();
    let result = serde_json::to_value(manager.wait_for_response(turn_id).await.unwrap()).unwrap();
    for (i, id) in ["r", "s", "m", "x"].iter().enumerate() {
        let entry = &result["answers"][i];
        assert_eq!(entry["id"], *id);
        assert_eq!(entry["answer"], answers[*id]);
        assert_eq!(entry.get("rating").is_some(), *id == "s");
    }
}

#[tokio::test]
async fn ranking_requires_a_permutation_and_keeps_its_order() {
    let manager = SessionManager::new();
    let screen = serde_json::from_value(serde_json::json!({
        "title":"T","questions":[
            {"id":"r","text":"Rank","ranking":true,"options":["A,B","B","C"]},
            {"id":"blank","text":"Skip","ranking":true,"options":["A","B"]}
        ]
    }))
    .unwrap();
    let turn_id = manager.present(screen).unwrap();
    let submit = |selected, quick| {
        manager.submit(serde_json::from_value(serde_json::json!({
            "turn_id":turn_id,"answers":{"r":{"selected":selected,"quick":quick,"supplement":"memo"}}
        })).unwrap())
    };
    for bad in [vec!["B"], vec!["B", "B", "C"], vec!["A,B", "B", "X"]] {
        assert!(submit(bad, None::<&str>).is_err());
    }
    let order = vec!["C", "A,B", "B"];
    assert!(submit(order.clone(), Some("おまかせ")).is_err());
    submit(order.clone(), None).unwrap();
    let result = serde_json::to_value(manager.wait_for_response(turn_id).await.unwrap()).unwrap();
    assert_eq!(
        result["answers"][0]["answer"]["selected"],
        serde_json::json!(order)
    );
    assert_eq!(
        result["answers"][1]["answer"]["selected"],
        serde_json::json!([])
    );
}

#[tokio::test]
async fn multiple_answers_round_trip() {
    let manager = SessionManager::new();
    let screen = serde_json::from_value(serde_json::json!({
            "title":"T","questions":[{"id":"z","text":"Pick","multiple":true,"options":["A,B","C\nD"]},{"id":"a","text":"Note"}]
        })).unwrap();
    let turn_id = manager.present(screen).unwrap();
    let submit = |selected, quick| {
        manager.submit(serde_json::from_value(serde_json::json!({
            "turn_id":turn_id, "answers":{"a":"ok","z":{"selected":selected,"supplement":"memo","quick":quick}}
        })).unwrap())
    };
    for bad in [vec!["X"], vec!["A,B", "A,B"]] {
        assert!(submit(bad, None::<&str>).is_err());
    }
    assert!(submit(vec!["A,B"], Some("おまかせ")).is_err());
    submit(vec!["A,B", "C\nD"], None).unwrap();
    let result = serde_json::to_value(manager.wait_for_response(turn_id).await.unwrap()).unwrap();
    let saved = serde_json::to_string(&manager.snapshot().response.unwrap()).unwrap();
    let restored: crate::model::UserResponse = serde_json::from_str(&saved).unwrap();
    assert_eq!(
        result["answers"],
        serde_json::to_value(restored.answers).unwrap()
    );
    assert_eq!(
        result["answers"][0]["answer"]["selected"],
        serde_json::json!(["A,B", "C\nD"])
    );
    assert_eq!(result["answers"][0]["answer"]["supplement"], "memo");
    assert_eq!(result["answers"][1]["answer"], "ok");
}

#[tokio::test]
async fn submit_preserves_question_order_includes_unanswered_and_appends_extra_answers() {
    let manager = SessionManager::new();
    let turn_id = manager
        .present(ScreenPayload {
            title: "順序テスト".to_string(),
            sections: vec![],
            body_html: None,
            questions: vec![
                Question {
                    id: "z_first".to_string(),
                    text: "最初の質問".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                },
                Question {
                    id: "a_second".to_string(),
                    text: "2番目の質問".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: None,
                },
            ],
        })
        .unwrap();

    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::from([
                ("z_first".to_string(), "回答1".into()),
                ("extra_field".to_string(), "追加値".into()),
            ]),
            note: "メモ".to_string(),
        })
        .unwrap();

    let res = manager.wait_for_response(turn_id).await.unwrap();
    assert_eq!(
        res,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "順序テスト".to_string(),
            answers: vec![
                AnsweredQuestion {
                    rating: None,
                    id: "z_first".to_string(),
                    text: "最初の質問".to_string(),
                    answer: "回答1".into(),
                },
                AnsweredQuestion {
                    rating: None,
                    id: "a_second".to_string(),
                    text: "2番目の質問".to_string(),
                    answer: "".into(),
                },
                AnsweredQuestion {
                    rating: None,
                    id: "extra_field".to_string(),
                    text: String::new(),
                    answer: "追加値".into(),
                },
            ],
            note: "メモ".to_string(),
            image_path: None,
        }
    );
}

#[test]
fn submit_fails_when_not_awaiting_input() {
    let manager = SessionManager::new();
    let err = manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: 0,
            answers: BTreeMap::new(),
            note: String::new(),
        })
        .unwrap_err();
    assert_eq!(err, SubmitError::NotAwaitingInput);

    let turn_id = manager.present(sample_screen("Turn 1")).unwrap();
    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::new(),
            note: String::new(),
        })
        .unwrap();

    let second_err = manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::new(),
            note: String::new(),
        })
        .unwrap_err();
    assert_eq!(second_err, SubmitError::NotAwaitingInput);
}

#[tokio::test]
async fn submit_fails_on_turn_id_mismatch_and_preserves_state() {
    let manager = SessionManager::new();
    let turn_id = manager.present(sample_screen("Turn 1")).unwrap();

    let err = manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id: turn_id + 1,
            answers: BTreeMap::new(),
            note: String::new(),
        })
        .unwrap_err();
    assert_eq!(
        err,
        SubmitError::TurnMismatch {
            expected: turn_id,
            actual: turn_id + 1,
        }
    );
    assert_eq!(manager.snapshot().status, SessionStatus::AwaitingInput);

    manager
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::new(),
            note: "valid".to_string(),
        })
        .unwrap();
    match manager.wait_for_response(turn_id).await.unwrap() {
        WaitResponse::Submitted { note, .. } => assert_eq!(note, "valid"),
        other => panic!("expected Submitted, got {other:?}"),
    }
}
