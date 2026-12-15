use super::*;

fn page_request(turn_id: u64, page_drawing: Option<PageDrawing>) -> RespondRequest {
    RespondRequest {
        session_id: String::new(),
        turn_id,
        answers: BTreeMap::new(),
        note: String::new(),
        drawings: Vec::new(),
        page_drawing,
    }
}

fn page_drawing_request(
    manager: &SessionManager,
    turn_id: u64,
    page_drawing: PageDrawing,
    revision: usize,
    message: &str,
) -> CommentRequest {
    CommentRequest {
        session_id: manager.session_id().to_string(),
        turn_id,
        start: 0,
        end: 0,
        quote: "ページへの描き込み".to_string(),
        revision,
        message: message.to_string(),
        drawing: None,
        page_drawing: Some(page_drawing),
    }
}

#[tokio::test]
async fn submit_returns_page_drawing_in_the_wait_result_quantized() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    manager
        .submit(page_request(
            turn_id,
            Some(PageDrawing {
                shapes: vec![
                    pen(&[(0.123456, 0.5), (0.25, 0.987654)]),
                    rect((0.8, 0.9), (0.2, 0.1)),
                    line((0.9, 0.111111), (0.1, 0.5)),
                ],
                ref_width: 800.0,
                ref_height: 1200.0,
            }),
        ))
        .unwrap();

    let response = manager.wait_for_response(turn_id).await.unwrap();
    match response {
        WaitResponse::Submitted {
            drawings,
            page_drawing,
            ..
        } => {
            assert!(drawings.is_empty());
            let page_drawing = page_drawing.expect("page_drawing should be returned");
            assert_eq!(page_drawing.ref_width, 800.0);
            assert_eq!(page_drawing.ref_height, 1200.0);
            assert_eq!(
                page_drawing.shapes,
                vec![
                    pen(&[(0.1235, 0.5), (0.25, 0.9877)]),
                    rect((0.2, 0.1), (0.8, 0.9)),
                    line((0.9, 0.1111), (0.1, 0.5)),
                ],
                "page_drawing shapes are quantized on the same 4-decimal grid"
            );
        }
        other => panic!("expected Submitted, got {other:?}"),
    }
}

#[test]
fn submit_rejects_invalid_page_drawings_without_consuming_the_turn() {
    let invalid_cases = vec![
        PageDrawing {
            shapes: vec![],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: (0..=MAX_DRAWING_SHAPES)
                .map(|_| pen(&[(0.5, 0.5)]))
                .collect(),
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![rect((0.5, 0.5), (0.5, 0.5))],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![rect((0.5, 0.2), (0.5, 0.8))],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![line((0.25, 0.25), (0.25, 0.25))],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![pen(&[(1.5, 0.5)])],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![pen(&[(-0.1, 0.5)])],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![pen(&[(f64::NAN, 0.5)])],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![pen(&[(0.5, f64::INFINITY)])],
            ref_width: 800.0,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![pen(&[(0.5, 0.5)])],
            ref_width: f64::NAN,
            ref_height: 1200.0,
        },
        PageDrawing {
            shapes: vec![pen(&[(0.5, 0.5)])],
            ref_width: 800.0,
            ref_height: -1.0,
        },
    ];

    for bad in invalid_cases {
        let manager = SessionManager::new();
        let turn_id = manager.present(figure_screen()).unwrap();
        let err = manager
            .submit(page_request(turn_id, Some(bad.clone())))
            .unwrap_err();
        assert_eq!(
            err,
            SubmitError::InvalidDrawing,
            "bad page_drawing: {bad:?}"
        );
        assert_eq!(manager.snapshot().status, SessionStatus::AwaitingInput);
        // Turn was not consumed; a valid submit can follow.
        manager.submit(page_request(turn_id, None)).unwrap();
    }
}

#[test]
fn submit_enforces_exclusivity_and_combined_point_cap() {
    // 1. Both non-empty figure drawings and page_drawing in one submission are rejected.
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let err = manager
        .submit(RespondRequest {
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::new(),
            note: String::new(),
            drawings: vec![FigureDrawing {
                target: 0,
                shapes: vec![pen(&[(0.5, 0.5)])],
            }],
            page_drawing: Some(PageDrawing {
                shapes: vec![pen(&[(0.2, 0.2)])],
                ref_width: 800.0,
                ref_height: 1200.0,
            }),
        })
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing);
    assert_eq!(manager.snapshot().status, SessionStatus::AwaitingInput);

    // 2. Figure + page points jointly over 20,000 (each side alone <= 20,000) is rejected
    // both at submit() and in the shared-budget normalization helpers.
    let fig_shapes = (0..6)
        .map(|_| pen(&vec![(0.5, 0.5); MAX_PEN_POINTS]))
        .collect::<Vec<_>>(); // 12,000 points
    let page_shapes_over = (0..5)
        .map(|_| pen(&vec![(0.25, 0.25); MAX_PEN_POINTS]))
        .collect::<Vec<_>>(); // 10,000 points (12,000 + 10,000 = 22,000 > 20,000)
    let err = manager
        .submit(RespondRequest {
            session_id: String::new(),
            turn_id,
            answers: BTreeMap::new(),
            note: String::new(),
            drawings: vec![FigureDrawing {
                target: 0,
                shapes: fig_shapes.clone(),
            }],
            page_drawing: Some(PageDrawing {
                shapes: page_shapes_over.clone(),
                ref_width: 800.0,
                ref_height: 1200.0,
            }),
        })
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing);
    assert_eq!(manager.snapshot().status, SessionStatus::AwaitingInput);

    // Shared point budget helper check: 12,000 + 8,000 = 20,000 passes; 12,000 + 8,001 fails.
    let screen = figure_screen();
    let mut exact_points = 0usize;
    assert!(
        normalize_drawings_with_budget(
            vec![FigureDrawing {
                target: 0,
                shapes: fig_shapes.clone(),
            }],
            Some(&screen),
            &mut exact_points,
        )
        .is_some()
    );
    assert_eq!(exact_points, 12_000);
    let page_shapes_exact = (0..4)
        .map(|_| pen(&vec![(0.25, 0.25); MAX_PEN_POINTS]))
        .collect::<Vec<_>>(); // 8,000 points
    assert!(
        normalize_page_drawing(
            PageDrawing {
                shapes: page_shapes_exact,
                ref_width: 800.0,
                ref_height: 1200.0,
            },
            &mut exact_points,
        )
        .is_some()
    );
    assert_eq!(exact_points, MAX_DRAWING_POINTS);

    let mut over_points = 0usize;
    assert!(
        normalize_drawings_with_budget(
            vec![FigureDrawing {
                target: 0,
                shapes: fig_shapes,
            }],
            Some(&screen),
            &mut over_points,
        )
        .is_some()
    );
    let mut page_shapes_8001 = (0..4)
        .map(|_| pen(&vec![(0.25, 0.25); MAX_PEN_POINTS]))
        .collect::<Vec<_>>();
    page_shapes_8001.push(pen(&[(0.1, 0.1)]));
    assert!(
        normalize_page_drawing(
            PageDrawing {
                shapes: page_shapes_8001,
                ref_width: 800.0,
                ref_height: 1200.0,
            },
            &mut over_points,
        )
        .is_none(),
        "combined points over 20,000 must be rejected even when each side alone is under 20,000"
    );
}

#[tokio::test]
async fn page_drawing_comment_threads_anchor_and_reply_by_shapes_ignoring_ref_dims() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let raw_page = PageDrawing {
        shapes: vec![
            rect((0.8, 0.9), (0.2, 0.1)),
            pen(&[(0.123_456, 0.3), (0.4, 0.987_654)]),
        ],
        ref_width: 800.0,
        ref_height: 1200.0,
    };
    let expected_stored = PageDrawing {
        shapes: vec![
            rect((0.2, 0.1), (0.8, 0.9)),
            pen(&[(0.1235, 0.3), (0.4, 0.9877)]),
        ],
        ref_width: 800.0,
        ref_height: 1200.0,
    };

    manager
        .comment(page_drawing_request(
            &manager,
            turn_id,
            raw_page.clone(),
            0,
            "ページ全体のここは何？",
        ))
        .unwrap();

    let snapshot = manager.snapshot();
    assert_eq!(snapshot.threads.len(), 1);
    let thread = &snapshot.threads[0];
    assert_eq!(thread.drawing, None);
    assert_eq!(thread.page_drawing, Some(expected_stored.clone()));
    assert_eq!((thread.start, thread.end), (0, 0));
    assert_eq!(thread.messages, vec!["ページ全体のここは何？".to_string()]);

    let response = manager.wait_for_response(turn_id).await.unwrap();
    let WaitResponse::Comment {
        revision, thread, ..
    } = response
    else {
        panic!("expected a comment wait response, got {response:?}");
    };
    assert_eq!(revision, 1);
    assert_eq!(thread.drawing, None);
    assert_eq!(thread.page_drawing, Some(expected_stored.clone()));

    // Reply with DIFFERENT ref_width / ref_height still matches by normalized shapes.
    let reply_with_other_dims = PageDrawing {
        shapes: expected_stored.shapes.clone(),
        ref_width: 390.0,
        ref_height: 2400.0,
    };
    manager
        .reply(page_drawing_request(
            &manager,
            turn_id,
            reply_with_other_dims,
            1,
            "比較表のヘッダです",
        ))
        .unwrap();

    // Follow-up user comment with original unrounded coords & different dims also matches.
    let followup_raw = PageDrawing {
        shapes: raw_page.shapes,
        ref_width: 1024.0,
        ref_height: 900.0,
    };
    manager
        .comment(page_drawing_request(
            &manager,
            turn_id,
            followup_raw,
            2,
            "了解です",
        ))
        .unwrap();

    assert_eq!(manager.snapshot().threads.len(), 1);
    assert_eq!(
        manager.snapshot().threads[0].messages,
        vec![
            "ページ全体のここは何？".to_string(),
            "比較表のヘッダです".to_string(),
            "了解です".to_string(),
        ]
    );

    // A text comment never matches the page thread: start=0, end=0 without anchor is rejected,
    // and a valid text range creates its own separate thread.
    assert!(
        manager
            .comment(CommentRequest {
                session_id: manager.session_id().to_string(),
                turn_id,
                start: 0,
                end: 0,
                quote: "ページへの描き込み".to_string(),
                revision: 3,
                message: "should not match page thread".to_string(),
                drawing: None,
                page_drawing: None,
            })
            .is_err()
    );
    manager
        .comment(CommentRequest {
            session_id: manager.session_id().to_string(),
            turn_id,
            start: 0,
            end: 2,
            quote: "説明".to_string(),
            revision: 0,
            message: "テキスト質問".to_string(),
            drawing: None,
            page_drawing: None,
        })
        .unwrap();
    assert_eq!(manager.snapshot().threads.len(), 2);

    // A figure-drawing comment with identical shapes does not match the page thread either.
    manager
        .comment(drawing_request(
            &manager,
            turn_id,
            FigureDrawing {
                target: 0,
                shapes: expected_stored.shapes.clone(),
            },
            0,
            "図質問",
        ))
        .unwrap();
    assert_eq!(manager.snapshot().threads.len(), 3);
}

#[test]
fn page_drawing_comment_rejects_invalid_and_mixed_anchors_without_consuming_turn() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();

    // Empty shapes.
    assert!(
        manager
            .comment(page_drawing_request(
                &manager,
                turn_id,
                PageDrawing {
                    shapes: vec![],
                    ref_width: 800.0,
                    ref_height: 1200.0,
                },
                0,
                "質問",
            ))
            .is_err()
    );
    // Degenerate line.
    assert!(
        manager
            .comment(page_drawing_request(
                &manager,
                turn_id,
                PageDrawing {
                    shapes: vec![line((0.5, 0.5), (0.5, 0.5))],
                    ref_width: 800.0,
                    ref_height: 1200.0,
                },
                0,
                "質問",
            ))
            .is_err()
    );
    // Out-of-range point.
    assert!(
        manager
            .comment(page_drawing_request(
                &manager,
                turn_id,
                PageDrawing {
                    shapes: vec![pen(&[(1.2, 0.5)])],
                    ref_width: 800.0,
                    ref_height: 1200.0,
                },
                0,
                "質問",
            ))
            .is_err()
    );
    // Carrying both drawing and page_drawing is rejected.
    assert!(
        manager
            .comment(CommentRequest {
                session_id: manager.session_id().to_string(),
                turn_id,
                start: 0,
                end: 0,
                quote: "混在".to_string(),
                revision: 0,
                message: "質問".to_string(),
                drawing: Some(FigureDrawing {
                    target: 0,
                    shapes: vec![pen(&[(0.5, 0.5)])],
                }),
                page_drawing: Some(PageDrawing {
                    shapes: vec![pen(&[(0.5, 0.5)])],
                    ref_width: 800.0,
                    ref_height: 1200.0,
                }),
            })
            .is_err()
    );

    assert!(manager.snapshot().threads.is_empty());
    assert_eq!(manager.snapshot().status, SessionStatus::AwaitingInput);

    // Valid page comment afterwards succeeds.
    manager
        .comment(page_drawing_request(
            &manager,
            turn_id,
            PageDrawing {
                shapes: vec![pen(&[(0.5, 0.5)])],
                ref_width: 800.0,
                ref_height: 1200.0,
            },
            0,
            "有効な質問",
        ))
        .unwrap();
    assert_eq!(manager.snapshot().threads.len(), 1);
}
