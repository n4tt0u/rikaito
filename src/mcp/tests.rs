use std::sync::atomic::{AtomicUsize, Ordering};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::*;
use crate::model::{
    CloseResponse, PresentResponse, Question, ScreenPayload, SessionChoice, SessionStatus,
    StatusResponse,
};
use crate::store;

mod answers;
mod continuation;
mod deferred_reopen;
mod lifecycle;
mod metadata;
mod persistence;
mod ports;
mod status;
mod user_rules;
mod wire;

fn sample_screen(title: &str) -> ScreenPayload {
    ScreenPayload {
        title: title.to_string(),
        sections: vec![],
        body_html: Some("<h2>Summary</h2><p>Compare options</p>".to_string()),
        questions: vec![Question {
            id: "q1".to_string(),
            text: "Which approach?".to_string(),
            multiple: false,
            ranking: false,
            matrix: None,
            rating: None,
            number: None,
            options: Some(vec!["Plan A".to_string(), "Plan B".to_string()]),
        }],
    }
}

fn recording_opener(
    calls: Arc<std::sync::Mutex<Vec<String>>>,
    result: Result<(), String>,
) -> BrowserOpener {
    Arc::new(move |url: &str| {
        calls.lock().unwrap().push(url.to_string());
        result.clone()
    })
}

fn parse_port(url: &str) -> u16 {
    url.strip_prefix("http://127.0.0.1:")
        .unwrap()
        .trim_end_matches('/')
        .parse()
        .unwrap()
}

struct TempDir(std::path::PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static SEQ: AtomicUsize = AtomicUsize::new(1);
        let pid = std::process::id();
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("rikaito-mcp-test-{label}-{pid}-{seq}"));
        std::fs::create_dir_all(&path).expect("failed to create temp test directory");
        Self(path)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
