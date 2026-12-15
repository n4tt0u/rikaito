use std::collections::BTreeMap;
use std::process::Stdio;
use std::time::Duration;

use rikaito::model::{
    AnsweredQuestion, CloseReason, Question, RespondRequest, ScreenPayload, WaitResponse,
};
use rikaito::server::{self, ServerOptions};
use rikaito::session::SessionManager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::process::Command;

async fn post_empty(addr: std::net::SocketAddr, path: &str) -> u16 {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.unwrap();
    let text = String::from_utf8(raw).unwrap();
    text.lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .parse()
        .unwrap()
}

#[tokio::test]
async fn cli_wait_prints_json_to_stdout_and_exits_zero_on_submit() {
    let session = SessionManager::new();
    let mut server = server::start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let addr = server.addr();

    let turn_id = session
        .present(ScreenPayload {
            title: "CLI E2E".to_string(),
            sections: vec![],
            body_html: Some("<p>Test</p>".to_string()),
            questions: vec![Question {
                id: "q1".to_string(),
                text: "Approve?".to_string(),
                multiple: false,
                ranking: false,
                matrix: None,
                rating: None,
                number: None,
                options: Some(vec!["はい".to_string(), "いいえ".to_string()]),
            }],
        })
        .unwrap();

    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
        addr.port(),
        session.session_id()
    );
    let bin = env!("CARGO_BIN_EXE_rikaito");
    let child = Command::new(bin)
        .args(["wait", &wait_url])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("failed to spawn rikaito wait");

    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut answers = BTreeMap::new();
    answers.insert("q1".to_string(), "はい".into());
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: session.session_id().to_string(),
            turn_id,
            answers,
            note: "背景待機OK".to_string(),
        })
        .unwrap();

    let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
        .await
        .expect("rikaito wait timed out")
        .unwrap();

    assert!(
        output.status.success(),
        "expected exit 0, got {:?}; stderr: {}",
        output.status.code(),
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8(output.stdout).unwrap();
    let parsed: WaitResponse = serde_json::from_str(stdout.trim()).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "CLI E2E".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Approve?".to_string(),
                answer: "はい".into(),
            }],
            note: "背景待機OK".to_string(),
            image_path: None,
        }
    );

    server.close_and_wait(CloseReason::AiClosed).await;
}

#[tokio::test]
async fn cli_wait_exits_zero_with_closed_json_on_explicit_close_and_tab_close() {
    // 1. Explicit End button (/api/close)
    {
        let session = SessionManager::new();
        let mut server = server::start_local(session.clone(), ServerOptions::default())
            .await
            .unwrap();
        let addr = server.addr();
        let turn_id = session
            .present(ScreenPayload {
                title: "Explicit Close CLI".to_string(),
                sections: vec![],
                body_html: None,
                questions: vec![],
            })
            .unwrap();

        let wait_url = format!(
            "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
            addr.port(),
            session.session_id()
        );
        let bin = env!("CARGO_BIN_EXE_rikaito");
        let child = Command::new(bin)
            .args(["wait", &wait_url])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("failed to spawn rikaito wait");

        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            post_empty(
                addr,
                &format!("/api/close?session_id={}", session.session_id())
            )
            .await,
            200
        );

        let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
            .await
            .expect("rikaito wait timed out on /api/close")
            .unwrap();
        assert!(
            output.status.success(),
            "expected exit 0 on close, got {:?}; stderr: {}",
            output.status.code(),
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8(output.stdout).unwrap();
        let parsed: WaitResponse = serde_json::from_str(stdout.trim()).unwrap();
        assert_eq!(
            parsed,
            WaitResponse::Closed {
                turn_id,
                reason: CloseReason::UserEnded,
            }
        );

        tokio::time::timeout(Duration::from_secs(3), server.wait_stopped())
            .await
            .expect("server should stop after /api/close");
    }

    // 2. Implicit tab close (/api/tab-closing + grace)
    {
        let session = SessionManager::new();
        let mut server = server::start_local(
            session.clone(),
            ServerOptions {
                tab_close_grace: Duration::from_millis(120),
                shutdown_timeout: Duration::from_secs(2),
                on_close: None,
                ..ServerOptions::default()
            },
        )
        .await
        .unwrap();
        let addr = server.addr();
        let turn_id = session
            .present(ScreenPayload {
                title: "Tab Close CLI".to_string(),
                sections: vec![],
                body_html: None,
                questions: vec![],
            })
            .unwrap();

        let wait_url = format!(
            "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
            addr.port(),
            session.session_id()
        );
        let bin = env!("CARGO_BIN_EXE_rikaito");
        let child = Command::new(bin)
            .args(["wait", &wait_url])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("failed to spawn rikaito wait");

        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(
            post_empty(
                addr,
                &format!("/api/tab-closing?session_id={}", session.session_id())
            )
            .await,
            202
        );

        let output = tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
            .await
            .expect("rikaito wait timed out on /api/tab-closing")
            .unwrap();
        assert!(
            output.status.success(),
            "expected exit 0 on tab close, got {:?}; stderr: {}",
            output.status.code(),
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8(output.stdout).unwrap();
        let parsed: WaitResponse = serde_json::from_str(stdout.trim()).unwrap();
        assert_eq!(
            parsed,
            WaitResponse::Closed {
                turn_id,
                reason: CloseReason::TabClosed,
            }
        );

        tokio::time::timeout(Duration::from_secs(3), server.wait_stopped())
            .await
            .expect("server should stop after /api/tab-closing");
    }
}

#[tokio::test]
async fn cli_wait_exits_nonzero_with_stderr_on_conflict_or_bad_args() {
    let session = SessionManager::new();
    let mut server = server::start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let addr = server.addr();

    let bin = env!("CARGO_BIN_EXE_rikaito");
    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id=42&session_id={}",
        addr.port(),
        session.session_id()
    );
    let output = Command::new(bin)
        .args(["wait", &wait_url])
        .output()
        .await
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("409"), "stderr: {stderr}");

    let bad_args = Command::new(bin)
        .args(["unknown-subcommand"])
        .output()
        .await
        .unwrap();
    assert_eq!(bad_args.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&bad_args.stderr).contains("Usage:"));

    server.close_and_wait(CloseReason::AiClosed).await;
}

#[tokio::test]
async fn cli_wait_returns_immediately_when_already_submitted() {
    let session = SessionManager::new();
    let mut server = server::start_local(session.clone(), ServerOptions::default())
        .await
        .unwrap();
    let addr = server.addr();

    let turn_id = session
        .present(ScreenPayload {
            title: "Pre-submitted".to_string(),
            sections: vec![],
            body_html: None,
            questions: vec![Question {
                id: "q1".to_string(),
                text: "Done?".to_string(),
                multiple: false,
                ranking: false,
                matrix: None,
                rating: None,
                number: None,
                options: None,
            }],
        })
        .unwrap();
    let mut answers = BTreeMap::new();
    answers.insert("q1".to_string(), "先に回答済み".into());
    session
        .submit(RespondRequest {
            drawings: Vec::new(),
            page_drawing: None,
            session_id: session.session_id().to_string(),
            turn_id,
            answers,
            note: "即返却".to_string(),
        })
        .unwrap();

    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
        addr.port(),
        session.session_id()
    );
    let bin = env!("CARGO_BIN_EXE_rikaito");
    let output = tokio::time::timeout(
        Duration::from_secs(3),
        Command::new(bin).args(["wait", &wait_url]).output(),
    )
    .await
    .expect("rikaito wait timed out on already-submitted turn")
    .unwrap();

    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    let parsed: WaitResponse = serde_json::from_str(stdout.trim()).unwrap();
    assert_eq!(
        parsed,
        WaitResponse::Submitted {
            corrections: vec![],
            drawings: vec![],
            page_drawing: None,
            turn_id,
            title: "Pre-submitted".to_string(),
            answers: vec![AnsweredQuestion {
                rating: None,
                id: "q1".to_string(),
                text: "Done?".to_string(),
                answer: "先に回答済み".into(),
            }],
            note: "即返却".to_string(),
            image_path: None,
        }
    );

    server.close_and_wait(CloseReason::AiClosed).await;
}

async fn run_wait(response: &str) -> std::process::Output {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let response = response.to_owned();
    let server_task = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            request.push(stream.read_u8().await.unwrap());
        }
        stream.write_all(response.as_bytes()).await.unwrap();
    });

    let wait_url = format!(
        "http://127.0.0.1:{}/api/wait?turn_id=1&session_id=test-session",
        addr.port()
    );
    let bin = env!("CARGO_BIN_EXE_rikaito");
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(bin).args(["wait", &wait_url]).output(),
    )
    .await
    .expect("rikaito wait hung after server closed")
    .unwrap();

    server_task.await.unwrap();
    output
}

#[tokio::test]
async fn cli_wait_rejects_incomplete_or_invalid_responses_without_stdout() {
    for (response, diagnostic) in [
        ("", "closed"),
        (
            "HTTP/1.1 200 OK\r\nContent-Length: 2, 3\r\n\r\n{}",
            "Content-Length",
        ),
        (
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n",
            "Content-Length",
        ),
        (
            "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{\"status\":",
            "Content-Length",
        ),
        (
            "HTTP/1.1 200 OK\r\ncontent-length: 1\r\n\r\n{}",
            "Content-Length",
        ),
        (
            "HTTP/1.1 200 OK\r\nContent-Length: bad\r\n\r\n{}",
            "Content-Length",
        ),
        ("HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n{", "JSON"),
        ("HTTP/1.1 200 OK\r\n\r\n{}{}", "JSON"),
        (
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n",
            "chunk",
        ),
        (
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1\r\n{\r\n0\r\n\r\n",
            "JSON",
        ),
        (
            "HTTP/1.1 409 Conflict\r\n\r\nturn_id mismatch",
            "HTTP 409: turn_id mismatch",
        ),
    ] {
        let output = run_wait(response).await;
        assert_eq!(output.status.code(), Some(1), "{response:?}");
        assert!(output.stdout.is_empty(), "{response:?}");
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains(diagnostic), "{response:?}: {stderr}");
    }
}

#[tokio::test]
async fn cli_wait_preserves_json_bytes_after_http_decoding() {
    let comment = r#"{"status": "comment","session_id":"s","turn_id":1,"revision":1,"thread":{"start":0,"end":1,"quote":"案","messages":["質問"]}}"#;
    for response in [
        format!("HTTP/1.1 200 OK\r\n\r\n{comment}"),
        format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{comment}",
            comment.len()
        ),
        format!(
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{comment}\r\n0\r\n\r\n",
            comment.len()
        ),
    ] {
        let output = run_wait(&response).await;
        assert!(output.status.success(), "{output:?}");
        assert_eq!(output.stdout, format!("{comment}\n").as_bytes());
    }
}
