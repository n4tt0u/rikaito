use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static SEQ: AtomicUsize = AtomicUsize::new(1);
        let pid = std::process::id();
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("rikaito-cli-{label}-{pid}-{seq}"));
        std::fs::create_dir_all(&path).expect("failed to create temp test directory");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

use rikaito::model::{CloseReason, PresentResponse, SessionStatus, StatusResponse, WaitResponse};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{ChildStdin, ChildStdout, Command};

async fn send_json(stdin: &mut ChildStdin, payload: &Value) {
    stdin
        .write_all(format!("{payload}\n").as_bytes())
        .await
        .unwrap();
    stdin.flush().await.unwrap();
}

async fn read_json(lines: &mut tokio::io::Lines<BufReader<ChildStdout>>) -> Value {
    read_packet(lines).await.0
}

async fn read_packet(lines: &mut tokio::io::Lines<BufReader<ChildStdout>>) -> (Value, usize) {
    let line = tokio::time::timeout(Duration::from_secs(5), lines.next_line())
        .await
        .expect("timed out reading JSON-RPC response")
        .expect("failed reading stdout")
        .expect("unexpected EOF on MCP stdout");
    (
        serde_json::from_str(&line).expect("stdout line must be valid JSON-RPC"),
        line.len(),
    )
}

async fn init_mcp(
    stdin: &mut ChildStdin,
    lines: &mut tokio::io::Lines<BufReader<ChildStdout>>,
) -> Value {
    send_json(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "cli-lifecycle-test", "version": "0.1" }
            }
        }),
    )
    .await;
    let (init_resp, bytes) = read_packet(lines).await;
    eprintln!("initialize {bytes} bytes");
    assert_eq!(init_resp["id"], 1);
    assert!(init_resp["result"]["serverInfo"]["name"] == "rikaito");

    send_json(
        stdin,
        &json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }),
    )
    .await;
    init_resp["result"].clone()
}

async fn cli_info_stdout(args: &[&str], data_dir: &Path, port: &str) -> String {
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(env!("CARGO_BIN_EXE_rikaito"))
            .args(args)
            .env("RIKAITO_PORT", port)
            .env("RIKAITO_DATA_DIR", data_dir)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .unwrap_or_else(|_| panic!("{args:?} did not exit"))
    .unwrap();
    assert_eq!(
        output.status.code(),
        Some(0),
        "{args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty(), "{args:?}: {:?}", output.stderr);
    assert!(
        !data_dir.exists(),
        "{args:?} initialized the data directory"
    );
    String::from_utf8(output.stdout).unwrap()
}

#[tokio::test]
async fn cli_help_is_mode_specific_and_does_not_start_a_server() {
    let temp = TempDir::new("help");
    let data_dir = temp.path().join("not-created");
    let cases = [
        (
            &["--help"][..],
            &["-h"][..],
            &[
                "Usage:",
                "MCP over stdio",
                "first presentation opens a browser",
                "wait <WAIT_URL>",
                "serve-history [OPTIONS]",
                "read-only",
                "--version",
            ][..],
        ),
        (
            &["wait", "--help"][..],
            &["wait", "-h"][..],
            &["Usage: rikaito wait <WAIT_URL>", "wait URL returned by MCP"][..],
        ),
        (
            &["serve-history", "--help"][..],
            &["serve-history", "-h"][..],
            &[
                "Usage: rikaito serve-history [OPTIONS]",
                "read-only",
                "--port <PORT>",
                "--allow-host <HOST>",
                "--data-dir <PATH>",
                "--session-ttl-days <DAYS>",
            ][..],
        ),
    ];
    for (long, short, markers) in cases {
        let help = cli_info_stdout(long, &data_dir, "0").await;
        for marker in markers {
            assert!(help.contains(marker), "{long:?} missing {marker}: {help}");
        }
        assert_eq!(
            help,
            cli_info_stdout(short, &data_dir, "invalid-port").await
        );
    }
}

#[tokio::test]
async fn cli_version_matches_mcp_initialize_without_starting_a_server() {
    let temp = TempDir::new("version");
    let data_dir = temp.path().join("not-created");
    let version = cli_info_stdout(&["--version"], &data_dir, "0").await;
    assert_eq!(
        version,
        cli_info_stdout(&["-V"], &data_dir, "invalid-port").await
    );
    assert_eq!(
        version.trim_end(),
        concat!("rikaito ", env!("CARGO_PKG_VERSION"))
    );

    let mut child = Command::new(env!("CARGO_BIN_EXE_rikaito"))
        .env_remove("RIKAITO_PORT")
        .env("RIKAITO_DATA_DIR", "off")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let init = init_mcp(&mut stdin, &mut lines).await;
    let server_version = init["serverInfo"]["version"].as_str().unwrap();
    assert_eq!(version.trim_end(), format!("rikaito {server_version}"));
}

#[tokio::test]
async fn cli_does_not_let_help_mask_invalid_arguments() {
    let cases = [
        (&["--unknown", "--help"][..], "unknown argument: --unknown"),
        (
            &["serve-history", "--no-open"][..],
            "unknown argument: --no-open",
        ),
        (&["wait"][..], "Usage: rikaito"),
    ];
    for (args, diagnostic) in cases {
        let output = Command::new(env!("CARGO_BIN_EXE_rikaito"))
            .args(args)
            .output()
            .await
            .unwrap();
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(stderr.starts_with(diagnostic), "{args:?}: {stderr}");
        assert!(
            stderr.contains(rikaito::config::USAGE),
            "{args:?}: {stderr}"
        );
    }
}

#[tokio::test]
async fn presentation_rules_are_shared_at_initialize_and_updated_across_connections() {
    let dir = TempDir::new("rules");
    let file = dir.path().join("rules.md");
    let first = "- 結論から書く。\n";
    let updated = "- 結論から書く。\n- 図は SVG で。\n";
    for expected in ["", first, updated] {
        if expected == first {
            std::fs::write(&file, first).unwrap();
        }
        let mut child = Command::new(env!("CARGO_BIN_EXE_rikaito"))
            .arg("--data-dir")
            .arg(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let init = init_mcp(&mut stdin, &mut lines).await;
        let instructions = init["instructions"].as_str().unwrap();
        assert!(instructions.ends_with(&format!(
            "Presentation rules snapshot (rules.md):\n{expected}"
        )));
        send_json(
            &mut stdin,
            &json!({"jsonrpc":"2.0","id":4,"method":"tools/list"}),
        )
        .await;
        let (list, bytes) = read_packet(&mut lines).await;
        eprintln!("tools/list {bytes} bytes, rules {} bytes", expected.len());
        let tools = list["result"]["tools"].as_array().unwrap();
        let update = tools
            .iter()
            .find(|tool| tool["name"] == "rikaito_update_section")
            .unwrap();
        let update_desc = update["description"].as_str().unwrap();
        for marker in [
            "submitted",
            "latest presentation",
            "section_id",
            "new turn",
            "wait_executable",
            "rikaito_reply",
        ] {
            assert!(update_desc.contains(marker), "missing {marker}");
        }
        let present = tools
            .iter()
            .find(|tool| tool["name"] == "rikaito_present")
            .unwrap();
        let desc = present["description"].as_str().unwrap();
        let body = present["inputSchema"]["properties"]["body_html"]["description"]
            .as_str()
            .unwrap();
        assert!(body.contains("<pre class=\"chart\">"));
        let sections = present["inputSchema"]["properties"]["sections"]["description"]
            .as_str()
            .unwrap();
        for marker in [
            "instead of body_html",
            "unique nonblank IDs",
            "without surrounding whitespace",
            "rikaito_update_section",
        ] {
            assert!(sections.contains(marker), "missing {marker}");
        }
        // Inspect the Question shape that models actually see, not just the Rust structs.
        let input_schema = &present["inputSchema"];
        let items = &input_schema["properties"]["questions"]["items"];
        let question = match items["$ref"].as_str() {
            Some(reference) => input_schema
                .pointer(reference.strip_prefix('#').unwrap())
                .expect("Question schema reference must resolve"),
            None => items,
        };
        let fields = question["properties"]
            .as_object()
            .expect("Question properties");
        for field in [
            "id", "text", "options", "multiple", "ranking", "rating", "number",
        ] {
            assert!(
                fields.contains_key(field),
                "Question schema missing {field}"
            );
        }
        let schema = present["inputSchema"].to_string();
        for marker in [
            "15 digits",
            "exact decimal integer string or null",
            "Both null mean blank",
            "for number questions keep the numeric field and show candidates in body_html",
            "delegates the decision",
            "re-present the same question",
        ] {
            assert!(schema.contains(marker), "missing {marker}");
        }
        for text in [instructions, desc] {
            for marker in [
                "rikaito_get_rules",
                "before composing the first screen",
                "rikaito_update_rules",
                "background",
                "wait_executable",
                "wait_args",
                "comment",
                "rikaito_reply",
                "After delivery immediately restart the same wait",
                "submitted",
                "rikaito_close",
                "closed",
                "Only set session if the user explicitly requests a new dialogue or resumption",
                "image_path",
                "red boxes",
                "rikaito_progress",
                "rikaito_update_section",
                "sections",
            ] {
                assert!(text.contains(marker), "missing {marker}");
            }
            assert!(!text.contains("<pre class=\"chart\">"));
        }

        if expected == first {
            send_json(&mut stdin, &json!({
                "jsonrpc":"2.0", "id":2, "method":"tools/call",
                "params":{"name":"rikaito_update_rules","arguments":{"expected":first,"rules":updated}}
            })).await;
            let response = read_json(&mut lines).await;
            assert_eq!(response["result"]["isError"], false, "{response}");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), updated);
        }
        send_json(
            &mut stdin,
            &json!({
                "jsonrpc":"2.0", "id":3, "method":"tools/call",
                "params":{"name":"rikaito_get_rules","arguments":{}}
            }),
        )
        .await;
        let response = read_json(&mut lines).await;
        let rules: Value =
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(
            rules["rules"],
            if expected.is_empty() { "" } else { updated }
        );
        drop(stdin);
        assert!(child.wait().await.unwrap().success());
    }
}

#[tokio::test]
async fn mcp_binary_supports_status_preferred_port_fallback_no_open_and_idle_timeout() {
    let data_dir = TempDir::new("lifecycle");
    let probe = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred_port = probe.local_addr().unwrap().port();
    drop(probe);

    let bin = env!("CARGO_BIN_EXE_rikaito");
    let mut server1 = Command::new(bin)
        .args([
            "--port",
            &preferred_port.to_string(),
            "--idle-timeout",
            "2",
            "--no-open",
        ])
        .env("RIKAITO_DATA_DIR", data_dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("failed to spawn rikaito server1");

    let mut stdin1 = server1.stdin.take().unwrap();
    let mut lines1 = BufReader::new(server1.stdout.take().unwrap()).lines();
    init_mcp(&mut stdin1, &mut lines1).await;

    // 1. Initial rikaito_status -> idle, inactive
    send_json(
        &mut stdin1,
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "rikaito_status", "arguments": {} }
        }),
    )
    .await;
    let status_resp = read_json(&mut lines1).await;
    assert_eq!(status_resp["result"]["isError"], false);
    let initial_status: StatusResponse = serde_json::from_str(
        status_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert!(!initial_status.active);
    assert_eq!(initial_status.status, SessionStatus::Idle);
    assert_eq!(initial_status.turn_id, 0);
    assert_eq!(initial_status.url, None);

    // 2. rikaito_present binds the preferred port
    send_json(
        &mut stdin1,
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "rikaito_present",
                "arguments": { "title": "Preferred Port Test" }
            }
        }),
    )
    .await;
    let pres_resp = read_json(&mut lines1).await;
    assert_eq!(pres_resp["result"]["isError"], false);
    let pres1: PresentResponse =
        serde_json::from_str(pres_resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(pres1.url, format!("http://127.0.0.1:{preferred_port}/"));

    // 3. Second instance requesting same port falls back to an ephemeral port
    let mut server2 = Command::new(bin)
        .env("RIKAITO_PORT", preferred_port.to_string())
        .env("RIKAITO_NO_OPEN", "1")
        .env("RIKAITO_DATA_DIR", data_dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("failed to spawn rikaito server2");
    let mut stdin2 = server2.stdin.take().unwrap();
    let mut lines2 = BufReader::new(server2.stdout.take().unwrap()).lines();
    init_mcp(&mut stdin2, &mut lines2).await;

    send_json(
        &mut stdin2,
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "rikaito_present",
                "arguments": { "title": "Fallback Port Test" }
            }
        }),
    )
    .await;
    let pres2_resp = read_json(&mut lines2).await;
    let pres2: PresentResponse =
        serde_json::from_str(pres2_resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_ne!(pres2.url, pres1.url);

    // Closing stdin2 shuts down server2 cleanly
    drop(stdin2);
    drop(lines2);
    let status2 = tokio::time::timeout(Duration::from_secs(5), server2.wait())
        .await
        .expect("server2 should exit on stdin EOF")
        .unwrap();
    assert!(status2.success());

    // 4. Start `rikaito wait` on server1 while polling `rikaito_status`
    //    (proving `rikaito_status` does NOT reset the 2-second idle timeout)
    let wait_child = Command::new(bin)
        .args(["wait", &pres1.wait_url])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("failed to spawn rikaito wait");

    tokio::time::sleep(Duration::from_millis(600)).await;
    send_json(
        &mut stdin1,
        &json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "rikaito_status", "arguments": {} }
        }),
    )
    .await;
    let mid_resp = read_json(&mut lines1).await;
    let mid_status: StatusResponse =
        serde_json::from_str(mid_resp["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert!(mid_status.active);
    assert_eq!(mid_status.status, SessionStatus::AwaitingInput);
    assert_eq!(mid_status.turn_id, 1);
    assert_eq!(mid_status.title.as_deref(), Some("Preferred Port Test"));

    // Keep stdin1 OPEN while idle timeout fires!
    let wait_output = tokio::time::timeout(Duration::from_secs(6), wait_child.wait_with_output())
        .await
        .expect("rikaito wait should wake on idle timeout")
        .unwrap();
    assert!(
        wait_output.status.success(),
        "expected exit 0, stderr: {}",
        String::from_utf8_lossy(&wait_output.stderr)
    );
    let wait_json: WaitResponse =
        serde_json::from_str(String::from_utf8(wait_output.stdout).unwrap().trim()).unwrap();
    assert_eq!(
        wait_json,
        WaitResponse::Closed {
            turn_id: 1,
            reason: CloseReason::IdleTimeout,
        }
    );

    // server1 itself must exit cleanly even with stdin1 still held open
    let status1 = tokio::time::timeout(Duration::from_secs(5), server1.wait())
        .await
        .expect("server1 must exit on idle timeout even with open stdin")
        .unwrap();
    assert!(status1.success());
    drop(stdin1);

    // Preferred port is released
    assert!(
        TcpStream::connect(("127.0.0.1", preferred_port))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn cli_rejects_invalid_flags_and_env_with_exit_code_2() {
    let bin = env!("CARGO_BIN_EXE_rikaito");

    let bad_port = Command::new(bin)
        .args(["--port", "70000"])
        .output()
        .await
        .unwrap();
    assert_eq!(bad_port.status.code(), Some(2));

    let bad_timeout = Command::new(bin)
        .args(["--idle-timeout", "0"])
        .output()
        .await
        .unwrap();
    assert_eq!(bad_timeout.status.code(), Some(2));

    let bad_env = Command::new(bin)
        .env("RIKAITO_NO_OPEN", "invalid")
        .output()
        .await
        .unwrap();
    assert_eq!(bad_env.status.code(), Some(2));
}

#[tokio::test]
async fn idle_timeout_exits_cleanly_even_before_mcp_initialize() {
    let data_dir = TempDir::new("idle-before-init");
    let bin = env!("CARGO_BIN_EXE_rikaito");
    let mut server = Command::new(bin)
        .args(["--idle-timeout", "1", "--no-open"])
        .env("RIKAITO_DATA_DIR", data_dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("failed to spawn rikaito");

    // Keep stdin open and intentionally do NOT send MCP initialize
    let _open_stdin = server.stdin.take().unwrap();
    let status = tokio::time::timeout(Duration::from_secs(4), server.wait())
        .await
        .expect("rikaito should exit on idle timeout even before MCP initialize")
        .unwrap();
    assert!(status.success());
}

#[tokio::test]
async fn record_owner_blocks_reopen_until_exit() {
    use tokio::io::AsyncReadExt;
    let dir = TempDir::new("owner");
    let root = dir.path().join("sessions");
    let start = || async {
        let mut child = Command::new(env!("CARGO_BIN_EXE_rikaito"))
            .args(["--no-open", "--data-dir"])
            .arg(dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
        init_mcp(&mut input, &mut output).await;
        (child, input, output)
    };
    let present = |id, session: Value| {
        json!({"jsonrpc":"2.0","id":id,"method":"tools/call",
        "params":{"name":"rikaito_present","arguments":{"title":"test","session":session}}})
    };
    let decode = |v: Value| -> PresentResponse {
        serde_json::from_str(
            v["result"]["content"][0]["text"]
                .as_str()
                .unwrap_or_else(|| panic!("{v}")),
        )
        .unwrap()
    };
    async fn flush_history(present: &PresentResponse) {
        let host = present
            .url
            .trim_start_matches("http://")
            .trim_end_matches('/');
        let mut stream = TcpStream::connect(host).await.unwrap();
        stream
            .write_all(
                format!("GET /api/sessions HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n")
                    .as_bytes(),
            )
            .await
            .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    }
    let (mut a, mut ai, mut ao) = start().await;
    send_json(&mut ai, &present(2, json!("continue"))).await;
    let first = decode(read_json(&mut ao).await);
    let host = first
        .url
        .trim_start_matches("http://")
        .trim_end_matches('/');
    let mut stream = TcpStream::connect(host).await.unwrap();
    let body = json!({"session_id":first.session_id,"turn_id":1,"note":"keep"});
    let req = format!(
        "POST /api/respond HTTP/1.1\r\nHost: {host}\r\nOrigin: http://{host}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.to_string().len()
    );
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    let wait = Command::new(env!("CARGO_BIN_EXE_rikaito"))
        .args(&first.wait_args)
        .output()
        .await
        .unwrap();
    assert!(wait.status.success());
    flush_history(&first).await;
    let (mut b, mut bi, mut bo) = start().await;
    send_json(&mut bi, &present(2, json!("latest"))).await;
    let conflict = read_json(&mut bo).await;
    assert_eq!(
        conflict["error"]["data"]["reason"], "record_in_use",
        "{conflict}"
    );
    let selected = json!({"record_id":first.session_id});
    send_json(&mut bi, &present(4, selected.clone())).await;
    assert_eq!(
        read_json(&mut bo).await["error"]["data"]["reason"],
        "record_in_use"
    );
    let load = || rikaito::store::load_record(&root, &first.session_id).unwrap();
    assert_eq!(load().turns[0].response.as_ref().unwrap().note, "keep");
    send_json(&mut ai, &present(3, json!("continue"))).await;
    assert_eq!(decode(read_json(&mut ao).await).turn_id, 2);
    drop(ai);
    assert!(a.wait().await.unwrap().success());
    send_json(&mut bi, &present(5, json!("new"))).await;
    let other = decode(read_json(&mut bo).await);
    assert_eq!(other.turn_id, 1);
    send_json(&mut bi, &present(6, selected.clone())).await;
    assert_eq!(
        read_json(&mut bo).await["error"]["data"]["reason"],
        "session_active"
    );
    send_json(&mut bi, &json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"rikaito_close","arguments":{}}})).await;
    assert!(read_json(&mut bo).await["result"].is_object());
    send_json(&mut bi, &present(8, json!({"record_id":"missing"}))).await;
    assert_eq!(
        read_json(&mut bo).await["error"]["data"]["reason"],
        "record_unavailable"
    );
    send_json(&mut bi, &present(9, selected.clone())).await;
    let third = decode(read_json(&mut bo).await);
    assert_eq!(third.turn_id, 3);
    flush_history(&third).await;
    let (mut c, mut ci, mut co) = start().await;
    assert_eq!(load().meta.turn_id, 3);
    b.kill().await.unwrap();
    send_json(&mut ci, &present(2, selected)).await;
    assert_eq!(decode(read_json(&mut co).await).turn_id, 4);
    drop(ci);
    assert!(c.wait().await.unwrap().success());
    let record = load();
    assert_eq!(record.meta.turn_count, 4);
    assert_eq!(record.turns.len(), 4);
    assert_eq!(record.turns[0].response.as_ref().unwrap().note, "keep");
}

#[tokio::test]
async fn invalid_mcp_question_formats_leave_the_visible_turn_unchanged() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_rikaito"))
        .args(["--no-open", "--port", "0", "--data-dir", "off"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    init_mcp(&mut stdin, &mut lines).await;

    send_json(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": "rikaito_present", "arguments": {"title": "架空の研修", "questions": []}}
        }),
    )
    .await;
    let result = read_json(&mut lines).await;
    let presented: PresentResponse =
        serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();

    let cases = [
        (
            json!({"id":"q", "text":"優先順", "multiple":true, "ranking":true, "options":["A","B"]}),
            "cannot combine multiple, ranking or matrix",
        ),
        (
            json!({"id":"q", "text":"明瞭さ", "rating":{"1":"不明","5":"明瞭"}, "options":["A","B"]}),
            "rating requires nonblank labels",
        ),
        (
            json!({"id":"q", "text":"参加人数", "number":{"unit":"人","min":10,"max":0}}),
            "number requires a unit, ordered bounds",
        ),
    ];
    for (index, (question, expected)) in cases.into_iter().enumerate() {
        let id = index + 3;
        send_json(
            &mut stdin,
            &json!({
                "jsonrpc": "2.0", "id": id, "method": "tools/call",
                "params": {"name": "rikaito_present", "arguments": {"title": "不正な形式", "questions": [question]}}
            }),
        )
        .await;
        let result = read_json(&mut lines).await;
        assert_eq!(result["id"], id, "{result}");
        assert_eq!(result["error"]["code"], -32602, "{result}");
        let message = result["error"]["message"].as_str().unwrap();
        assert!(message.contains(expected), "{message}");
    }

    send_json(
        &mut stdin,
        &json!({
            "jsonrpc": "2.0", "id": 10, "method": "tools/call",
            "params": {"name": "rikaito_status", "arguments": {}}
        }),
    )
    .await;
    let result = read_json(&mut lines).await;
    let status: StatusResponse =
        serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        status.session_id.as_deref(),
        Some(presented.session_id.as_str())
    );
    assert_eq!(status.turn_id, presented.turn_id);
    assert_eq!(status.title.as_deref(), Some("架空の研修"));
    assert_eq!(status.status, SessionStatus::AwaitingInput);

    drop(stdin);
    assert!(child.wait().await.unwrap().success());
}
