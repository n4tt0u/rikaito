use std::process::ExitCode;
use std::time::Duration;

use rmcp::ServiceExt;
use tracing_subscriber::EnvFilter;

use rikaito::config::{CommandMode, HistoryConfig, ServerConfig, parse_args};
use rikaito::lifecycle::{self, ParentWatcher};
use rikaito::mcp::{RikaitoMcp, default_browser_opener};
use rikaito::model::CloseReason;
use rikaito::wait;

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = match parse_args(&args, |key| std::env::var(key).ok()) {
        Ok(mode) => mode,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::from(2);
        }
    };

    match mode {
        CommandMode::Print(text) => {
            println!("{text}");
            ExitCode::SUCCESS
        }
        CommandMode::Wait { url } => match wait::wait_for_url(&url).await {
            Ok(body) => {
                println!("{body}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("{err}");
                ExitCode::FAILURE
            }
        },
        CommandMode::Serve(config) => match run_mcp_server(config).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("rikaito server error: {err}");
                ExitCode::FAILURE
            }
        },
        CommandMode::ServeHistory(config) => match run_history_server(config).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("rikaito history server error: {err}");
                ExitCode::FAILURE
            }
        },
    }
}

fn init_tracing() {
    // MCP stdio uses stdout for JSON-RPC messages, so all logs MUST go to stderr.
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_ansi(false)
        .init();
}

async fn run_history_server(config: HistoryConfig) -> Result<(), Box<dyn std::error::Error>> {
    init_tracing();
    rikaito::server::serve_history(config).await?;
    Ok(())
}

async fn run_mcp_server(config: ServerConfig) -> Result<(), Box<dyn std::error::Error>> {
    // Capture parent identity immediately at startup, before MCP handshake.
    let parent_watcher = ParentWatcher::capture();

    init_tracing();

    let mut mcp_server = RikaitoMcp::new(default_browser_opener())
        .with_preferred_port(config.port)
        .with_no_open(config.no_open)
        .with_allowed_hosts(config.allowed_hosts);
    if let Some(data_dir) = config.data_dir {
        mcp_server = mcp_server.with_persistence(data_dir, config.session_ttl_days);
    }
    if let Some(log) = mcp_server.lifecycle_log() {
        log.record(
            "process_start",
            serde_json::json!({ "pid": std::process::id() }),
        );
        rikaito::lifelog::install_panic_hook(log);
    }
    let activity_rx = mcp_server.subscribe_activity();
    let shutdown_handle = mcp_server.clone();

    let (watcher_cancel_tx, watcher_cancel_rx) = tokio::sync::watch::channel(false);

    let mut parent_exit = std::pin::pin!(async move {
        if parent_watcher.wait_for_exit(watcher_cancel_rx).await {
            return;
        }
        std::future::pending::<()>().await;
    });

    let mut idle_exit = std::pin::pin!(async move {
        match config.idle_timeout {
            Some(timeout) => lifecycle::wait_for_idle_timeout(activity_rx, timeout).await,
            None => std::future::pending::<()>().await,
        }
    });

    // Guard the MCP initialize handshake itself with parent-exit and idle-timeout watchers.
    let running = tokio::select! {
        res = mcp_server.serve(rmcp::transport::stdio()) => res?,
        _ = &mut parent_exit => {
            tracing::info!("parent process exited before MCP initialization; shutting down rikaito");
            let _ = watcher_cancel_tx.send(true);
            shutdown_handle.shutdown_with_reason(CloseReason::AiClosed).await;
            std::process::exit(0);
        }
        _ = &mut idle_exit => {
            tracing::info!("idle timeout reached before MCP initialization; shutting down rikaito");
            let _ = watcher_cancel_tx.send(true);
            shutdown_handle.shutdown_with_reason(CloseReason::IdleTimeout).await;
            std::process::exit(0);
        }
    };

    let cancel_token = running.cancellation_token();
    let mut waiting = std::pin::pin!(running.waiting());
    let (close_reason, forced_exit) = tokio::select! {
        res = &mut waiting => {
            res?;
            (CloseReason::AiClosed, false)
        }
        _ = &mut parent_exit => {
            tracing::info!("parent process exited; shutting down rikaito");
            cancel_token.cancel();
            let _ = tokio::time::timeout(Duration::from_secs(1), &mut waiting).await;
            (CloseReason::AiClosed, true)
        }
        _ = &mut idle_exit => {
            tracing::info!("idle timeout reached; shutting down rikaito");
            cancel_token.cancel();
            let _ = tokio::time::timeout(Duration::from_secs(1), &mut waiting).await;
            (CloseReason::IdleTimeout, true)
        }
    };

    let _ = watcher_cancel_tx.send(true);
    shutdown_handle.shutdown_with_reason(close_reason).await;

    // On parent exit or idle timeout, stdin may still be held open by an orphaned or
    // long-lived host pipe. Exit immediately once HTTP shutdown has finished so Tokio's
    // background stdin reader cannot keep the process alive.
    if forced_exit {
        std::process::exit(0);
    }

    Ok(())
}
