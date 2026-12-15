use super::*;

#[tokio::test]
async fn submit_returns_drawings_in_the_wait_result_quantized() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    manager
        .submit(request(
            turn_id,
            vec![FigureDrawing {
                target: 1,
                shapes: vec![
                    pen(&[(0.123456, 0.5), (0.25, 0.987654)]),
                    // Dragged from the bottom-right corner: the stored
                    // rectangle is normalized to (min corner, max corner).
                    rect((0.8, 0.9), (0.2, 0.1)),
                    // A line keeps its direction: endpoints are not swapped.
                    line((0.9, 0.111111), (0.1, 0.5)),
                ],
            }],
        ))
        .unwrap();

    let response = manager.wait_for_response(turn_id).await.unwrap();
    match response {
        WaitResponse::Submitted { drawings, .. } => {
            assert_eq!(drawings.len(), 1);
            assert_eq!(drawings[0].target, 1);
            assert_eq!(
                drawings[0].shapes,
                vec![
                    pen(&[(0.1235, 0.5), (0.25, 0.9877)]),
                    rect((0.2, 0.1), (0.8, 0.9)),
                    line((0.9, 0.1111), (0.1, 0.5)),
                ],
                "coordinates are stored on a 4-decimal grid"
            );
        }
        other => panic!("expected Submitted, got {other:?}"),
    }
}

#[tokio::test]
async fn submit_without_drawings_keeps_the_response_empty() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    manager.submit(request(turn_id, vec![])).unwrap();
    let response = manager.wait_for_response(turn_id).await.unwrap();
    match response {
        WaitResponse::Submitted { drawings, .. } => assert!(drawings.is_empty()),
        other => panic!("expected Submitted, got {other:?}"),
    }
}

#[test]
fn submit_rejects_a_drawing_for_a_missing_figure() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let err = manager
        .submit(request(
            turn_id,
            vec![FigureDrawing {
                target: 2,
                shapes: vec![pen(&[(0.5, 0.5)])],
            }],
        ))
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing);
    // The turn is still open: a corrected response can follow.
    manager.submit(request(turn_id, vec![])).unwrap();
}

#[test]
fn submit_rejects_out_of_range_and_non_finite_points() {
    for bad in [
        (1.5, 0.5),
        (-0.1, 0.5),
        (f64::NAN, 0.5),
        (0.5, f64::INFINITY),
    ] {
        let manager = SessionManager::new();
        let turn_id = manager.present(figure_screen()).unwrap();
        let err = manager
            .submit(request(
                turn_id,
                vec![FigureDrawing {
                    target: 0,
                    shapes: vec![pen(&[bad])],
                }],
            ))
            .unwrap_err();
        assert_eq!(err, SubmitError::InvalidDrawing, "point {bad:?}");
    }
    // Corner shapes validate both endpoints the same way.
    for bad_shape in [
        rect((1.5, 0.5), (0.2, 0.2)),
        line((0.2, 0.2), (f64::NAN, 0.5)),
    ] {
        let manager = SessionManager::new();
        let turn_id = manager.present(figure_screen()).unwrap();
        let err = manager
            .submit(request(
                turn_id,
                vec![FigureDrawing {
                    target: 0,
                    shapes: vec![bad_shape.clone()],
                }],
            ))
            .unwrap_err();
        assert_eq!(err, SubmitError::InvalidDrawing, "shape {bad_shape:?}");
    }
}

#[test]
fn submit_rejects_degenerate_corner_shapes() {
    // A rectangle or line whose endpoints coincide after quantization
    // carries no extent: it is rejected, not stored as a dot.
    for shape in [
        rect((0.5, 0.5), (0.5, 0.5)),
        line((0.25, 0.25), (0.25, 0.25)),
        rect((0.10001, 0.5), (0.10004, 0.5)),
        // Zero width or height: an SVG rect with a zero dimension
        // renders nothing, so it is degenerate too.
        rect((0.5, 0.2), (0.5, 0.8)),
        rect((0.2, 0.5), (0.8, 0.5)),
    ] {
        let manager = SessionManager::new();
        let turn_id = manager.present(figure_screen()).unwrap();
        let err = manager
            .submit(request(
                turn_id,
                vec![FigureDrawing {
                    target: 0,
                    shapes: vec![shape.clone()],
                }],
            ))
            .unwrap_err();
        assert_eq!(err, SubmitError::InvalidDrawing, "shape {shape:?}");
    }
}

#[test]
fn submit_rejects_duplicate_targets_and_empty_or_oversized_shapes() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let one = FigureDrawing {
        target: 0,
        shapes: vec![pen(&[(0.5, 0.5)])],
    };
    let err = manager
        .submit(request(turn_id, vec![one.clone(), one.clone()]))
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing, "duplicate target");

    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let err = manager
        .submit(request(
            turn_id,
            vec![FigureDrawing {
                target: 0,
                shapes: vec![],
            }],
        ))
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing, "no shapes");

    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let err = manager
        .submit(request(
            turn_id,
            vec![FigureDrawing {
                target: 0,
                shapes: vec![pen(&[])],
            }],
        ))
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing, "pen without points");

    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let err = manager
        .submit(request(
            turn_id,
            vec![FigureDrawing {
                target: 0,
                shapes: (0..=MAX_DRAWING_SHAPES)
                    .map(|_| pen(&[(0.5, 0.5)]))
                    .collect(),
            }],
        ))
        .unwrap_err();
    assert_eq!(err, SubmitError::InvalidDrawing, "too many shapes");
}

#[tokio::test]
async fn drawing_comment_threads_anchor_to_the_drawing_and_reply_by_drawing() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    // Dragged from the bottom-right: the stored anchor is normalized
    // exactly like a submitted drawing.
    let dragged = FigureDrawing {
        target: 1,
        shapes: vec![rect((0.8, 0.9), (0.2, 0.1)), pen(&[(0.3, 0.3), (0.4, 0.4)])],
    };
    let stored = FigureDrawing {
        target: 1,
        shapes: vec![rect((0.2, 0.1), (0.8, 0.9)), pen(&[(0.3, 0.3), (0.4, 0.4)])],
    };
    manager
        .comment(drawing_request(
            &manager,
            turn_id,
            dragged,
            0,
            "この囲みは何？",
        ))
        .unwrap();

    let snapshot = manager.snapshot();
    assert_eq!(snapshot.threads.len(), 1);
    let thread = &snapshot.threads[0];
    assert_eq!(thread.drawing, Some(stored.clone()));
    assert_eq!((thread.start, thread.end), (0, 0));
    assert_eq!(thread.messages, vec!["この囲みは何？".to_string()]);

    // The wait surfaces the drawing thread so the AI can answer it in place.
    let response = manager.wait_for_response(turn_id).await.unwrap();
    assert!(!manager.snapshot().answer_delivered);
    let WaitResponse::Comment {
        revision, thread, ..
    } = response
    else {
        panic!("expected a comment wait response, got {response:?}");
    };
    assert_eq!(revision, 1);
    assert_eq!(thread.drawing, Some(stored.clone()));

    manager
        .reply(drawing_request(
            &manager,
            turn_id,
            stored.clone(),
            1,
            "凡例です",
        ))
        .unwrap();
    // An identical retry is a no-op, not a duplicate message.
    manager
        .reply(drawing_request(&manager, turn_id, stored, 1, "凡例です"))
        .unwrap();
    let snapshot = manager.snapshot();
    assert_eq!(
        snapshot.threads[0].messages,
        vec!["この囲みは何？".to_string(), "凡例です".to_string()]
    );

    // A different drawing is a different thread.
    manager
        .comment(drawing_request(
            &manager,
            turn_id,
            FigureDrawing {
                target: 1,
                shapes: vec![line((0.1, 0.1), (0.9, 0.9))],
            },
            0,
            "この線は？",
        ))
        .unwrap();
    assert_eq!(manager.snapshot().threads.len(), 2);
}

#[test]
fn drawing_comment_matches_the_quantized_anchor() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    let raw = FigureDrawing {
        target: 0,
        shapes: vec![pen(&[(0.123_456_789, 0.5), (0.25, 0.987_654_321)])],
    };
    manager
        .comment(drawing_request(
            &manager,
            turn_id,
            raw.clone(),
            0,
            "ここは？",
        ))
        .unwrap();
    let stored = manager.snapshot().threads[0].drawing.clone().unwrap();
    assert_eq!(
        stored.shapes,
        vec![pen(&[(0.1235, 0.5), (0.25, 0.9877)])],
        "stored anchors are rounded to 4 decimal places"
    );
    // A reply copying the stored (rounded) values matches the thread,
    // and so does one carrying the original long floats.
    manager
        .reply(drawing_request(&manager, turn_id, stored, 1, "回答"))
        .unwrap();
    manager
        .comment(drawing_request(&manager, turn_id, raw, 2, "追加の質問"))
        .unwrap();
    assert_eq!(manager.snapshot().threads.len(), 1);
    assert_eq!(manager.snapshot().threads[0].messages.len(), 3);
}

#[test]
fn drawing_comment_rejects_invalid_anchors_without_consuming_the_turn() {
    let manager = SessionManager::new();
    let turn_id = manager.present(figure_screen()).unwrap();
    // A figure that does not exist.
    assert!(
        manager
            .comment(drawing_request(
                &manager,
                turn_id,
                FigureDrawing {
                    target: 9,
                    shapes: vec![pen(&[(0.5, 0.5)])],
                },
                0,
                "質問",
            ))
            .is_err()
    );
    // A degenerate shape carries no extent to anchor to.
    assert!(
        manager
            .comment(drawing_request(
                &manager,
                turn_id,
                FigureDrawing {
                    target: 0,
                    shapes: vec![line((0.5, 0.5), (0.5, 0.5))],
                },
                0,
                "質問",
            ))
            .is_err()
    );
    // Nothing was stored and the turn is still open for a valid comment.
    assert!(manager.snapshot().threads.is_empty());
    manager
        .comment(drawing_request(
            &manager,
            turn_id,
            FigureDrawing {
                target: 0,
                shapes: vec![pen(&[(0.5, 0.5)])],
            },
            0,
            "有効な質問",
        ))
        .unwrap();
    assert_eq!(manager.snapshot().threads.len(), 1);
}
