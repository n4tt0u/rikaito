use rmcp::ServiceExt;
use tokio::io::{AsyncBufReadExt, BufReader};

use super::*;

#[tokio::test]
async fn mcp_json_rpc_wire_roundtrip_supports_present_and_close() {
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let server = RikaitoMcp::new(recording_opener(opened_urls.clone(), Ok(())))
        .with_executable("C:\\tools\\rikaito.exe".to_string());
    let shutdown_handle = server.clone();

    let (client_io, server_io) = tokio::io::duplex(64 * 1024);
    let server_task = tokio::spawn(async move {
        let running = server.serve(server_io).await.unwrap();
        let _ = running.waiting().await;
    });

    let (client_read, mut client_write) = tokio::io::split(client_io);
    let mut lines = BufReader::new(client_read).lines();

    // 1. initialize
    let init_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": { "name": "test-client", "version": "0.1.0" }
        }
    });
    client_write
        .write_all(format!("{init_req}\n").as_bytes())
        .await
        .unwrap();
    let init_resp: serde_json::Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(init_resp["id"], 1);
    assert!(init_resp["result"]["capabilities"]["tools"].is_object());
    let wire_instructions = init_resp["result"]["instructions"]
        .as_str()
        .expect("initialize response must include instructions");
    assert!(wire_instructions.contains("submitted"));
    assert!(wire_instructions.contains("rikaito_present"));
    assert!(wire_instructions.contains("do not move the reply back to chat"));
    assert!(wire_instructions.contains("chat log"));
    assert!(wire_instructions.contains("brief summary"));

    // 2. notifications/initialized
    client_write
        .write_all(b"{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n")
        .await
        .unwrap();

    // 3. tools/call rikaito_present -> starts HTTP server on demand and returns immediately
    let call_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": {
            "name": "rikaito_present",
            "arguments": {
                "title": "Wire Test",
                "body_html": "<p>Hi</p>",
                "questions": [{ "id": "q1", "text": "Proceed?" }]
            }
        }
    });
    client_write
        .write_all(format!("{call_req}\n").as_bytes())
        .await
        .unwrap();

    let call_resp: serde_json::Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(call_resp["id"], 2);
    assert_eq!(call_resp["result"]["isError"], false);
    let text = call_resp["result"]["content"][0]["text"].as_str().unwrap();
    let parsed: PresentResponse = serde_json::from_str(text).unwrap();
    assert_eq!(parsed.turn_id, 1);
    assert_eq!(parsed.wait_executable, "C:\\tools\\rikaito.exe");
    assert_eq!(*opened_urls.lock().unwrap(), vec![parsed.url.clone()]);

    // 4. tools/call rikaito_close -> stops HTTP server and releases port
    let close_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 3,
        "method": "tools/call",
        "params": {
            "name": "rikaito_close",
            "arguments": {}
        }
    });
    client_write
        .write_all(format!("{close_req}\n").as_bytes())
        .await
        .unwrap();
    let close_resp: serde_json::Value = serde_json::from_str(
        &tokio::time::timeout(Duration::from_secs(3), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(close_resp["id"], 3);
    assert_eq!(close_resp["result"]["isError"], false);
    let close_text = close_resp["result"]["content"][0]["text"].as_str().unwrap();
    let close_parsed: CloseResponse = serde_json::from_str(close_text).unwrap();
    assert_eq!(
        close_parsed,
        CloseResponse {
            closed: true,
            was_active: true,
        }
    );

    let port = parse_port(&parsed.url);
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());

    drop(client_write);
    drop(lines);
    let _ = tokio::time::timeout(Duration::from_secs(3), server_task).await;
    shutdown_handle.shutdown().await;
}
