use std::fmt;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Debug)]
pub enum WaitClientError {
    InvalidUrl(String),
    Io(std::io::Error),
    ServerClosed,
    MalformedResponse(String),
    HttpStatus { status: u16, body: String },
}

impl fmt::Display for WaitClientError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidUrl(msg) => write!(f, "invalid wait URL: {msg}"),
            Self::Io(err) => write!(f, "failed to communicate with rikaito server: {err}"),
            Self::ServerClosed => {
                write!(
                    f,
                    "rikaito server closed the connection before sending a response"
                )
            }
            Self::MalformedResponse(msg) => write!(f, "malformed HTTP response: {msg}"),
            Self::HttpStatus { status, body } => {
                if body.trim().is_empty() {
                    write!(f, "rikaito server returned HTTP {status}")
                } else {
                    write!(f, "rikaito server returned HTTP {status}: {}", body.trim())
                }
            }
        }
    }
}

impl std::error::Error for WaitClientError {}

impl From<std::io::Error> for WaitClientError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

pub fn parse_local_wait_url(url: &str) -> Result<(u16, String), WaitClientError> {
    let rest = url.strip_prefix("http://127.0.0.1:").ok_or_else(|| {
        WaitClientError::InvalidUrl("URL must start with http://127.0.0.1:<port>/".to_string())
    })?;

    let slash_idx = rest.find('/').ok_or_else(|| {
        WaitClientError::InvalidUrl("URL must include a path starting with '/'".to_string())
    })?;

    let port_str = &rest[..slash_idx];
    let path_and_query = &rest[slash_idx..];

    let port: u16 = port_str
        .parse()
        .map_err(|_| WaitClientError::InvalidUrl(format!("invalid port: {port_str:?}")))?;
    if port == 0 {
        return Err(WaitClientError::InvalidUrl(
            "port must not be 0".to_string(),
        ));
    }

    let query = path_and_query
        .strip_prefix("/api/wait?turn_id=")
        .ok_or_else(|| {
            WaitClientError::InvalidUrl(
                "path must be /api/wait?turn_id=<turn_id>&session_id=<session_id>".to_string(),
            )
        })?;
    let (turn_id_str, session_id) = query.split_once("&session_id=").ok_or_else(|| {
        WaitClientError::InvalidUrl(
            "path must be /api/wait?turn_id=<turn_id>&session_id=<session_id>".to_string(),
        )
    })?;
    let _turn_id: u64 = turn_id_str
        .parse()
        .map_err(|_| WaitClientError::InvalidUrl(format!("invalid turn_id: {turn_id_str:?}")))?;
    if session_id.is_empty()
        || !session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(WaitClientError::InvalidUrl(format!(
            "invalid session_id: {session_id:?}"
        )));
    }

    Ok((port, path_and_query.to_string()))
}

fn find_header_end(raw: &[u8]) -> Option<usize> {
    raw.windows(4).position(|window| window == b"\r\n\r\n")
}

fn decode_chunked(mut input: &[u8]) -> Result<Vec<u8>, WaitClientError> {
    let mut out = Vec::new();
    loop {
        let crlf = input.windows(2).position(|w| w == b"\r\n").ok_or_else(|| {
            WaitClientError::MalformedResponse("incomplete chunk size line".to_string())
        })?;
        let size_line = std::str::from_utf8(&input[..crlf])
            .map_err(|_| WaitClientError::MalformedResponse("non-UTF-8 chunk size".to_string()))?;
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_hex, 16).map_err(|_| {
            WaitClientError::MalformedResponse(format!("invalid chunk size: {size_hex:?}"))
        })?;
        input = &input[crlf + 2..];

        if size == 0 {
            // The last chunk is followed by optional trailers and a blank line.
            if input != b"\r\n" && !find_header_end(input).is_some_and(|end| end + 4 == input.len())
            {
                return Err(WaitClientError::MalformedResponse(
                    "invalid chunked response terminator".to_string(),
                ));
            }
            return Ok(out);
        }

        if !input
            .get(size..)
            .is_some_and(|rest| rest.starts_with(b"\r\n"))
        {
            return Err(WaitClientError::MalformedResponse(
                "truncated chunk payload".to_string(),
            ));
        }
        out.extend_from_slice(&input[..size]);
        input = &input[size + 2..];
    }
}

fn parse_http_response(raw: &[u8]) -> Result<(u16, String), WaitClientError> {
    if raw.is_empty() {
        return Err(WaitClientError::ServerClosed);
    }

    let header_end = find_header_end(raw).ok_or_else(|| {
        WaitClientError::MalformedResponse("missing HTTP header terminator".to_string())
    })?;
    let header_text = std::str::from_utf8(&raw[..header_end])
        .map_err(|_| WaitClientError::MalformedResponse("non-UTF-8 HTTP headers".to_string()))?;

    let mut lines = header_text.split("\r\n");
    let status_line = lines
        .next()
        .ok_or_else(|| WaitClientError::MalformedResponse("empty HTTP response".to_string()))?;
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    let status_str = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/1.") {
        return Err(WaitClientError::MalformedResponse(format!(
            "unexpected HTTP status line: {status_line:?}"
        )));
    }
    let status: u16 = status_str.parse().map_err(|_| {
        WaitClientError::MalformedResponse(format!("invalid HTTP status code: {status_str:?}"))
    })?;

    let body_bytes = &raw[header_end + 4..];
    let mut is_chunked = false;
    let mut has_length = false;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case("transfer-encoding") {
            is_chunked |= value.trim().eq_ignore_ascii_case("chunked");
        } else if name.trim().eq_ignore_ascii_case("content-length") {
            has_length = true;
            for length in value.split(',').map(str::trim) {
                if !length.bytes().all(|b| b.is_ascii_digit())
                    || length.parse::<usize>().ok() != Some(body_bytes.len())
                {
                    return Err(WaitClientError::MalformedResponse(format!(
                        "Content-Length {length:?} does not match {} received bytes",
                        body_bytes.len()
                    )));
                }
            }
        }
    }
    let decoded = if is_chunked {
        if has_length {
            return Err(WaitClientError::MalformedResponse(
                "chunked response with Content-Length".to_string(),
            ));
        }
        decode_chunked(body_bytes)?
    } else {
        body_bytes.to_vec()
    };

    let body = String::from_utf8(decoded).map_err(|_| {
        WaitClientError::MalformedResponse("response body is not valid UTF-8".to_string())
    })?;
    Ok((status, body))
}

pub async fn wait_for_url(url: &str) -> Result<String, WaitClientError> {
    let (port, path_and_query) = parse_local_wait_url(url)?;

    let mut stream = TcpStream::connect(("127.0.0.1", port)).await?;
    let request = format!(
        "GET {path_and_query} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await?;
    stream.flush().await?;

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await?;

    let (status, body) = parse_http_response(&raw)?;
    if status == 200 {
        serde_json::from_str::<serde_json::Value>(&body)
            .map_err(|err| WaitClientError::MalformedResponse(format!("invalid JSON: {err}")))?;
        Ok(body)
    } else {
        Err(WaitClientError::HttpStatus { status, body })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::time::Duration;

    use super::*;
    use crate::model::{
        AnsweredQuestion, CloseReason, Question, RespondRequest, ScreenPayload, WaitResponse,
    };
    use crate::server::{self, ServerOptions};
    use crate::session::SessionManager;

    fn sample_screen(title: &str) -> ScreenPayload {
        ScreenPayload {
            title: title.to_string(),
            sections: vec![],
            body_html: Some("<p>Body</p>".to_string()),
            questions: vec![Question {
                id: "q1".to_string(),
                text: "Choose?".to_string(),
                multiple: false,
                ranking: false,
                matrix: None,
                rating: None,
                number: None,
                options: Some(vec!["案A".to_string(), "案B".to_string()]),
            }],
        }
    }

    #[test]
    fn parses_valid_loopback_wait_url_and_rejects_unsafe_or_invalid_urls() {
        let (port, path) =
            parse_local_wait_url("http://127.0.0.1:54321/api/wait?turn_id=7&session_id=abc-123_4")
                .unwrap();
        assert_eq!(port, 54321);
        assert_eq!(path, "/api/wait?turn_id=7&session_id=abc-123_4");

        for bad in [
            "https://127.0.0.1:54321/api/wait?turn_id=1&session_id=s1",
            "http://example.com:80/api/wait?turn_id=1&session_id=s1",
            "http://127.0.0.1:notaport/api/wait?turn_id=1&session_id=s1",
            "http://127.0.0.1:0/api/wait?turn_id=1&session_id=s1",
            "http://127.0.0.1:54321",
            "http://127.0.0.1:54321/",
            "http://127.0.0.1:54321/api/events",
            "http://127.0.0.1:54321/api/wait?turn_id=1",
            "http://127.0.0.1:54321/api/wait?turn_id=1&session_id=",
            "http://127.0.0.1:54321/api/wait?turn_id=1&session_id=s1#frag",
            "http://127.0.0.1:54321/api/wait?turn_id=1&session_id=s1&extra=2",
            "http://127.0.0.1:54321/api/wait?turn_id=1&session_id=s1\r\nX-Inject: yes",
        ] {
            assert!(
                matches!(
                    parse_local_wait_url(bad),
                    Err(WaitClientError::InvalidUrl(_))
                ),
                "expected InvalidUrl for {bad:?}"
            );
        }
    }

    #[test]
    fn parses_chunked_http_response() {
        let raw = concat!(
            "HTTP/1.1 200 OK\r\n",
            "Transfer-Encoding: chunked\r\n",
            "\r\n",
            "7\r\n",
            "{\"ok\": \r\n",
            "5\r\n",
            "true}\r\n",
            "0\r\n",
            "\r\n"
        );
        let (status, body) = parse_http_response(raw.as_bytes()).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body, "{\"ok\": true}");
    }

    #[test]
    fn detects_empty_eof_as_server_closed() {
        let eof_err = parse_http_response(b"").unwrap_err();
        assert!(matches!(eof_err, WaitClientError::ServerClosed));
        let eof_msg = eof_err.to_string().to_ascii_lowercase();
        assert!(
            eof_msg.contains("closed"),
            "expected clear closed-connection error, got: {eof_msg}"
        );
    }

    #[tokio::test]
    async fn wait_for_url_receives_utf8_json_response_over_real_tcp() {
        let session = SessionManager::new();
        let mut server = server::start_local(session.clone(), ServerOptions::default())
            .await
            .unwrap();
        let addr = server.addr();

        let turn_id = session.present(sample_screen("日本語タイトル")).unwrap();
        let wait_url = format!(
            "http://127.0.0.1:{}/api/wait?turn_id={turn_id}&session_id={}",
            addr.port(),
            session.session_id()
        );

        let wait_task = tokio::spawn(async move { wait_for_url(&wait_url).await });

        tokio::task::yield_now().await;
        let mut answers = BTreeMap::new();
        answers.insert("q1".to_string(), "案A".into());
        session
            .submit(RespondRequest {
                drawings: Vec::new(),
                page_drawing: None,
                session_id: session.session_id().to_string(),
                turn_id,
                answers,
                note: "そのまま進めてください".to_string(),
            })
            .unwrap();

        let body = tokio::time::timeout(Duration::from_secs(3), wait_task)
            .await
            .expect("wait_for_url timed out")
            .unwrap()
            .unwrap();
        let parsed: WaitResponse = serde_json::from_str(&body).unwrap();
        assert_eq!(
            parsed,
            WaitResponse::Submitted {
                corrections: vec![],
                drawings: vec![],
                page_drawing: None,
                turn_id,
                title: "日本語タイトル".to_string(),
                answers: vec![AnsweredQuestion {
                    rating: None,
                    id: "q1".to_string(),
                    text: "Choose?".to_string(),
                    answer: "案A".into(),
                }],
                note: "そのまま進めてください".to_string(),
                image_path: None,
            }
        );

        server.close_and_wait(CloseReason::AiClosed).await;
    }

    #[tokio::test]
    async fn wait_for_url_returns_http_status_error_on_conflict() {
        let session = SessionManager::new();
        let mut server = server::start_local(session.clone(), ServerOptions::default())
            .await
            .unwrap();
        let addr = server.addr();

        let wait_url = format!(
            "http://127.0.0.1:{}/api/wait?turn_id=999&session_id={}",
            addr.port(),
            session.session_id()
        );
        let err = wait_for_url(&wait_url).await.unwrap_err();
        match err {
            WaitClientError::HttpStatus { status, body } => {
                assert_eq!(status, 409);
                assert!(body.contains("turn_id mismatch"), "body: {body}");
            }
            other => panic!("expected HttpStatus(409), got {other:?}"),
        }

        server.close_and_wait(CloseReason::AiClosed).await;
    }
}
