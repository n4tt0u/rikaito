use std::collections::BTreeMap;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tower::ServiceExt;

use super::*;
use crate::model::{
    AnsweredQuestion, Question, ScreenPayload, SessionSnapshot, SessionStatus, WaitResponse,
};

mod answers;
mod assets;
mod guard;
mod history;
mod lifecycle;
mod shutdown;
mod sse;

fn sample_screen(title: &str) -> ScreenPayload {
    ScreenPayload {
        title: title.to_string(),
        sections: vec![],
        body_html: Some("<p>Diagram</p>".to_string()),
        questions: vec![Question {
            id: "q1".to_string(),
            text: "Which option?".to_string(),
            multiple: false,
            ranking: false,
            matrix: None,
            rating: None,
            number: None,
            options: Some(vec!["A".to_string(), "B".to_string()]),
        }],
    }
}

async fn read_body_bytes(response: axum::response::Response) -> Vec<u8> {
    response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .to_vec()
}

const TEST_PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

struct SseTcpClient {
    reader: BufReader<TcpStream>,
    chunked: bool,
    buffer: String,
}

impl SseTcpClient {
    async fn connect(addr: SocketAddr) -> Self {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        stream
            .write_all(
                format!(
                    "GET /api/events HTTP/1.1\r\nHost: {addr}\r\nAccept: text/event-stream\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();

        let mut reader = BufReader::new(stream);
        let mut status_line = String::new();
        reader.read_line(&mut status_line).await.unwrap();
        assert!(
            status_line.starts_with("HTTP/1.1 200"),
            "unexpected status line: {status_line}"
        );

        let mut content_type = String::new();
        let mut chunked = false;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            if line == "\r\n" || line == "\n" || line.is_empty() {
                break;
            }
            let lower = line.to_ascii_lowercase();
            if let Some(val) = lower.strip_prefix("content-type:") {
                content_type = val.trim().to_string();
            }
            if lower.starts_with("transfer-encoding:") && lower.contains("chunked") {
                chunked = true;
            }
        }
        assert!(
            content_type.starts_with("text/event-stream"),
            "unexpected content-type: {content_type}"
        );

        Self {
            reader,
            chunked,
            buffer: String::new(),
        }
    }

    async fn read_next_event(&mut self) -> Option<(String, String)> {
        loop {
            if let Some(idx) = self.buffer.find("\n\n") {
                let frame = self.buffer[..idx].to_string();
                self.buffer.drain(..idx + 2);
                if frame.trim().is_empty() || frame.starts_with(':') {
                    continue;
                }
                let mut event_name = String::new();
                let mut data_lines = Vec::new();
                for line in frame.lines() {
                    if let Some(ev) = line.strip_prefix("event:") {
                        event_name = ev.trim().to_string();
                    } else if let Some(data) = line.strip_prefix("data:") {
                        data_lines.push(data.trim().to_string());
                    }
                }
                return Some((event_name, data_lines.join("\n")));
            }

            let chunk = if self.chunked {
                let mut size_line = String::new();
                let n = self.reader.read_line(&mut size_line).await.unwrap();
                if n == 0 {
                    return None;
                }
                let size = usize::from_str_radix(size_line.trim(), 16).unwrap();
                if size == 0 {
                    return None;
                }
                let mut bytes = vec![0u8; size];
                self.reader.read_exact(&mut bytes).await.unwrap();
                let mut crlf = [0u8; 2];
                self.reader.read_exact(&mut crlf).await.unwrap();
                String::from_utf8(bytes).unwrap()
            } else {
                let mut line = String::new();
                let n = self.reader.read_line(&mut line).await.unwrap();
                if n == 0 {
                    return None;
                }
                line
            };

            self.buffer.push_str(&chunk.replace("\r\n", "\n"));
        }
    }
}

struct ServerTempDir(PathBuf);

impl ServerTempDir {
    fn new(label: &str) -> Self {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
        let pid = std::process::id();
        let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("rikaito-server-test-{label}-{pid}-{seq}"));
        std::fs::create_dir_all(&path).expect("failed to create temp test directory");
        Self(path)
    }

    fn path(&self) -> &std::path::Path {
        &self.0
    }
}

impl Drop for ServerTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
