use std::time::Duration;

use super::*;
use crate::model::{AnsweredQuestion, Question};

mod answers;
mod figure_count;
mod figure_drawings;
mod lifecycle;
mod page_drawings;
mod persistence;
mod wait;

fn sample_screen(title: &str) -> ScreenPayload {
    ScreenPayload {
        title: title.to_string(),
        sections: vec![],
        body_html: Some("<p>Hello</p>".to_string()),
        questions: vec![Question {
            id: "q1".to_string(),
            text: "Pick one".to_string(),
            multiple: false,
            ranking: false,
            matrix: None,
            rating: None,
            number: None,
            options: Some(vec!["A".to_string(), "B".to_string()]),
        }],
    }
}

fn figure_screen() -> ScreenPayload {
    ScreenPayload {
        title: "Draw".to_string(),
        sections: vec![],
        body_html: Some(
            r#"<p>説明</p><svg viewBox="0 0 10 10"></svg><img src="data:image/png;base64,AA">"#
                .to_string(),
        ),
        questions: vec![Question {
            id: "q1".to_string(),
            text: "Pick one".to_string(),
            multiple: false,
            ranking: false,
            matrix: None,
            rating: None,
            number: None,
            options: None,
        }],
    }
}

fn pen(points: &[(f64, f64)]) -> DrawShape {
    DrawShape::Pen {
        points: points.to_vec(),
    }
}

fn rect(from: (f64, f64), to: (f64, f64)) -> DrawShape {
    DrawShape::Rect { from, to }
}

fn line(from: (f64, f64), to: (f64, f64)) -> DrawShape {
    DrawShape::Line { from, to }
}

fn request(turn_id: u64, drawings: Vec<FigureDrawing>) -> RespondRequest {
    RespondRequest {
        session_id: String::new(),
        turn_id,
        answers: BTreeMap::new(),
        note: String::new(),
        drawings,
        page_drawing: None,
    }
}

fn drawing_request(
    manager: &SessionManager,
    turn_id: u64,
    drawing: FigureDrawing,
    revision: usize,
    message: &str,
) -> CommentRequest {
    CommentRequest {
        session_id: manager.session_id().to_string(),
        turn_id,
        start: 0,
        end: 0,
        quote: "図への描き込み".to_string(),
        revision,
        message: message.to_string(),
        drawing: Some(drawing),
        page_drawing: None,
    }
}
