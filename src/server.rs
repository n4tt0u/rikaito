use std::convert::Infallible;
use std::future::IntoFuture;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use axum::Router;
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Json};
use axum::routing::{get, post};
use futures_util::stream::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_stream::wrappers::WatchStream;

use crate::config::HistoryConfig;
use crate::model::{CloseReason, RespondRequest, SessionSnapshot, SessionStatus};
use crate::session::{SessionManager, TabClosingAction};
use crate::store::{self, StoreWriter, TurnRecord};

pub const INDEX_HTML: &str = include_str!("../web/index.html");
pub const HISTORY_HTML: &str = include_str!("../web/history.html");
// Keep a single /style.css in cascade order for live, history and offline HTML export.
pub const STYLE_CSS: &str = concat!(
    include_str!("../web/style.css"),
    include_str!("../web/forms.css"),
    include_str!("../web/turns.css"),
);
pub const APP_JS: &str = include_str!("../web/app.js");
pub const HISTORY_JS: &str = include_str!("../web/history.js");
pub const THEME_JS: &str = include_str!("../web/theme.js");
pub const SANITIZE_JS: &str = include_str!("../web/sanitize.js");
pub const CHARTS_JS: &str = include_str!("../web/charts.js");
pub const CODE_JS: &str = include_str!("../web/code.js");
pub const DRAW_JS: &str = include_str!("../web/draw.js");
pub const DRAW_RENDER_JS: &str = include_str!("../web/draw-render.js");
pub const TABLE_JS: &str = include_str!("../web/table.js");
pub const TABS_JS: &str = include_str!("../web/tabs.js");
pub const STEPS_JS: &str = include_str!("../web/steps.js");
pub const MERMAID_JS: &str = include_str!("../web/mermaid.js");
pub const MERMAID_VENDOR_JS: &[u8] = include_bytes!("../web/vendor/mermaid.min.js");

type EmbeddedAsset = (&'static str, &'static str, &'static [u8]);

const JS: &str = "application/javascript";
const JS_UTF8: &str = "application/javascript; charset=utf-8";

const HISTORY_ASSETS: &[EmbeddedAsset] = &[
    (
        "/style.css",
        "text/css; charset=utf-8",
        STYLE_CSS.as_bytes(),
    ),
    ("/sanitize.js", JS, SANITIZE_JS.as_bytes()),
    ("/draw-render.js", JS, DRAW_RENDER_JS.as_bytes()),
    ("/theme.js", JS, THEME_JS.as_bytes()),
    ("/history.js", JS, HISTORY_JS.as_bytes()),
    ("/mermaid.js", JS_UTF8, MERMAID_JS.as_bytes()),
    ("/vendor/mermaid.min.js", JS_UTF8, MERMAID_VENDOR_JS),
    ("/charts.js", JS, CHARTS_JS.as_bytes()),
    ("/code.js", JS, CODE_JS.as_bytes()),
    ("/table.js", JS, TABLE_JS.as_bytes()),
    ("/tabs.js", JS, TABS_JS.as_bytes()),
    ("/steps.js", JS, STEPS_JS.as_bytes()),
];

const LIVE_ONLY_ASSETS: &[EmbeddedAsset] = &[
    ("/app.js", JS_UTF8, APP_JS.as_bytes()),
    ("/export.js", JS_UTF8, include_bytes!("../web/export.js")),
    ("/comments.js", JS, include_bytes!("../web/comments.js")),
    ("/draw.js", JS, DRAW_JS.as_bytes()),
];

pub const DEFAULT_TAB_CLOSE_GRACE: Duration = Duration::from_secs(30);
pub const DEFAULT_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
pub const DEFAULT_UNCOLLECTED_WAIT_GRACE: Duration = Duration::from_secs(15);

pub type CloseCallback = Arc<dyn Fn() + Send + Sync>;
pub type StaleTabCloseCallback = Arc<dyn Fn(u64, u64, u64) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerExitOutcome {
    Completed,
    Error(String),
    Panic(String),
}

#[derive(Debug, Clone)]
pub struct ServerExitInfo {
    pub port: u16,
    pub session_id: String,
    pub outcome: ServerExitOutcome,
}

pub type UnexpectedExitCallback = Arc<dyn Fn(ServerExitInfo) + Send + Sync>;

enum ServerTaskOutcome {
    Completed,
    Error(String),
    ForcedStop,
}

#[derive(Clone)]
pub struct HistoryStore {
    pub sessions_root: PathBuf,
    pub ttl_days: u64,
    pub writer: Option<StoreWriter>,
}

pub struct ServerOptions {
    pub port: u16,
    pub allowed_hosts: Vec<String>,
    pub tab_close_grace: Duration,
    pub shutdown_timeout: Duration,
    pub uncollected_wait_grace: Duration,
    pub on_close: Option<CloseCallback>,
    pub on_stale_tab_closing: Option<StaleTabCloseCallback>,
    pub history: Option<HistoryStore>,
    pub lifecycle_log: Option<crate::lifelog::LifecycleLog>,
    pub on_unexpected_exit: Option<UnexpectedExitCallback>,
}

impl Default for ServerOptions {
    fn default() -> Self {
        Self {
            port: 0,
            allowed_hosts: Vec::new(),
            tab_close_grace: DEFAULT_TAB_CLOSE_GRACE,
            shutdown_timeout: DEFAULT_SHUTDOWN_TIMEOUT,
            uncollected_wait_grace: DEFAULT_UNCOLLECTED_WAIT_GRACE,
            on_close: None,
            on_stale_tab_closing: None,
            history: None,
            lifecycle_log: None,
            on_unexpected_exit: None,
        }
    }
}

#[derive(Clone)]
struct ServerState {
    session: SessionManager,
    allowed_hosts: Vec<String>,
    shutdown_tx: watch::Sender<bool>,
    tab_close_grace: Duration,
    uncollected_wait_grace: Duration,
    on_close: Option<CloseCallback>,
    on_stale_tab_closing: Option<StaleTabCloseCallback>,
    history: Option<HistoryStore>,
    intentional_shutdown: Arc<AtomicBool>,
}

impl ServerState {
    fn trigger_close(&self, reason: CloseReason) {
        self.session.close(reason);
        self.finalize_shutdown();
    }

    fn finalize_shutdown(&self) {
        self.intentional_shutdown.store(true, Ordering::SeqCst);
        if let Some(cb) = &self.on_close {
            cb();
        }
        let mut collected_rx = self.session.subscribe_closed_collected();
        if !self.session.has_uncollected_closed_turn() {
            let _ = self.shutdown_tx.send(true);
            return;
        }
        let shutdown_tx = self.shutdown_tx.clone();
        let grace = self.uncollected_wait_grace;
        tokio::spawn(async move {
            let _ =
                tokio::time::timeout(grace, collected_rx.wait_for(|&collected| collected)).await;
            let _ = shutdown_tx.send(true);
        });
    }
}

pub struct RunningServer {
    addr: SocketAddr,
    session: SessionManager,
    shutdown_tx: watch::Sender<bool>,
    task: Option<JoinHandle<()>>,
    intentional_shutdown: Arc<AtomicBool>,
}

impl RunningServer {
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.addr.port())
    }

    pub fn session(&self) -> &SessionManager {
        &self.session
    }

    pub fn is_finished(&self) -> bool {
        self.task.as_ref().is_none_or(|handle| handle.is_finished())
    }

    pub fn subscribe_shutdown(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub fn trigger_shutdown(&self) {
        self.intentional_shutdown.store(true, Ordering::SeqCst);
        let _ = self.shutdown_tx.send(true);
    }

    pub async fn close_and_wait(&mut self, reason: CloseReason) {
        self.session.close(reason);
        self.intentional_shutdown.store(true, Ordering::SeqCst);
        let _ = self.shutdown_tx.send(true);
        self.wait_stopped().await;
    }

    pub async fn wait_stopped(&mut self) {
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

#[derive(Debug, Deserialize)]
struct WaitQuery {
    turn_id: u64,
    session_id: String,
}

#[derive(Debug, Default, Deserialize)]
struct ClientQuery {
    client_id: Option<String>,
    turn_id: Option<u64>,
    session_id: Option<String>,
}

impl ClientQuery {
    fn normalized_client_id(&self) -> Option<String> {
        self.client_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(ToOwned::to_owned)
    }

    fn normalized_session_id(&self) -> Option<&str> {
        self.session_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
    }
}

fn forbidden(message: &str) -> Response {
    (StatusCode::FORBIDDEN, Json(json!({ "error": message }))).into_response()
}

fn not_found(message: &str) -> Response {
    (StatusCode::NOT_FOUND, Json(json!({ "error": message }))).into_response()
}

/// Boundary guard for every route (Boundary Discipline: checks live at the
/// system edge, handlers stay free of re-validation). Rejects disallowed
/// `Host` values on all requests (DNS rebinding) and requires an Origin /
/// custom-header credential on state-changing POSTs (CSRF).
async fn guard_middleware(
    State(extra_hosts): State<Arc<Vec<String>>>,
    req: Request,
    next: Next,
) -> Response {
    let host = req
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    if !crate::guard::host_allowed(host, &extra_hosts) {
        return forbidden("host is not allowed");
    }
    if req.method() == Method::POST {
        let origin = req
            .headers()
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok());
        let has_request_header = req
            .headers()
            .get(crate::guard::REQUEST_HEADER_NAME)
            .and_then(|value| value.to_str().ok())
            == Some(crate::guard::REQUEST_HEADER_VALUE);
        if !crate::guard::state_change_allowed(host, origin, has_request_header) {
            return forbidden(
                "state-changing requests require a same-origin Origin or the rikaito request header",
            );
        }
    }
    next.run(req).await
}

fn add_asset_routes<S>(mut router: Router<S>, assets: &[EmbeddedAsset]) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    for &(path, content_type, body) in assets {
        router = router.route(
            path,
            get(move || async move { ([(header::CONTENT_TYPE, content_type)], body) }),
        );
    }
    router
}

fn build_history_api_router(history: Option<HistoryStore>) -> Router {
    Router::new()
        .route("/sessions", get(serve_history_list_page))
        .route("/sessions/{record_id}", get(serve_history_detail_page))
        .route("/api/sessions", get(get_sessions))
        .route("/api/sessions/{record_id}", get(get_session_detail))
        .route(
            "/api/sessions/{record_id}/turns/{turn_id}/image",
            get(get_reply_image),
        )
        .with_state(history)
}

pub fn build_history_router(history: HistoryStore, allowed_hosts: Vec<String>) -> Router {
    let normalized_hosts = Arc::new(crate::guard::normalize_extra_hosts(&allowed_hosts));
    let static_routes: Router = add_asset_routes(Router::new(), HISTORY_ASSETS);
    static_routes
        .merge(build_history_api_router(Some(history)))
        .layer(middleware::from_fn_with_state(
            normalized_hosts,
            guard_middleware,
        ))
}

fn build_router_with_state(state: ServerState) -> Router {
    let allowed_hosts = Arc::new(state.allowed_hosts.clone());
    let history_routes = build_history_api_router(state.history.clone());
    let shared_assets = add_asset_routes(Router::new(), HISTORY_ASSETS);
    let live_routes: Router = add_asset_routes(shared_assets, LIVE_ONLY_ASSETS)
        .route("/", get(serve_index))
        .route("/api/favorites/{record_id}", post(post_favorite))
        .route("/api/events", get(get_events))
        .route("/api/comment", post(post_comment))
        .route(
            "/api/respond",
            post(post_respond).layer(axum::extract::DefaultBodyLimit::max(10 * 1024 * 1024)),
        )
        .route("/api/withdraw", post(post_withdraw))
        .route("/api/correct", post(post_correct))
        .route("/api/wait", get(get_wait))
        .route("/api/close", post(post_close))
        .route("/api/tab-closing", post(post_tab_closing))
        .with_state(state);

    live_routes
        .merge(history_routes)
        .layer(middleware::from_fn_with_state(
            allowed_hosts,
            guard_middleware,
        ))
}

pub fn build_router(session: SessionManager) -> Router {
    build_router_with_history(session, None)
}

pub fn build_router_with_history(session: SessionManager, history: Option<HistoryStore>) -> Router {
    let (shutdown_tx, _) = watch::channel(false);
    build_router_with_state(ServerState {
        session,
        allowed_hosts: Vec::new(),
        shutdown_tx,
        tab_close_grace: DEFAULT_TAB_CLOSE_GRACE,
        uncollected_wait_grace: DEFAULT_UNCOLLECTED_WAIT_GRACE,
        on_close: None,
        on_stale_tab_closing: None,
        history,
        intentional_shutdown: Arc::new(AtomicBool::new(false)),
    })
}

async fn bind_local(port: u16) -> std::io::Result<TcpListener> {
    if port == 0 {
        TcpListener::bind("127.0.0.1:0").await
    } else {
        match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => Ok(listener),
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                tracing::warn!(
                    preferred_port = port,
                    "preferred port is already in use; falling back to an ephemeral port"
                );
                TcpListener::bind("127.0.0.1:0").await
            }
            Err(err) => Err(err),
        }
    }
}

pub async fn serve_history(config: HistoryConfig) -> std::io::Result<()> {
    let listener = bind_local(config.port).await?;
    let addr = listener.local_addr()?;
    let history = HistoryStore {
        sessions_root: config.data_dir.join("sessions"),
        ttl_days: config.session_ttl_days,
        writer: None,
    };
    let router = build_history_router(history, config.allowed_hosts);
    let url = format!("http://127.0.0.1:{}/sessions", addr.port());
    tracing::info!(%url, "rikaito history server listening");
    println!("{url}");

    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
}

pub async fn start_local(
    session: SessionManager,
    options: ServerOptions,
) -> std::io::Result<RunningServer> {
    let listener = bind_local(options.port).await?;
    let addr = listener.local_addr()?;
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let mut timeout_rx = shutdown_tx.subscribe();
    let shutdown_timeout = options.shutdown_timeout;
    let intentional = Arc::new(AtomicBool::new(false));
    let session_id = session.session_id().to_string();
    let port = addr.port();

    if let Some(log) = &options.lifecycle_log {
        log.record("http_started", serde_json::json!({ "port": port }));
    }

    let state = ServerState {
        session: session.clone(),
        allowed_hosts: crate::guard::normalize_extra_hosts(&options.allowed_hosts),
        shutdown_tx: shutdown_tx.clone(),
        tab_close_grace: options.tab_close_grace,
        uncollected_wait_grace: options.uncollected_wait_grace,
        on_close: options.on_close,
        on_stale_tab_closing: options.on_stale_tab_closing,
        history: options.history,
        intentional_shutdown: Arc::clone(&intentional),
    };
    let router = build_router_with_state(state);

    let mut server_fut = Box::pin(
        axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.wait_for(|&closed| closed).await;
            })
            .into_future(),
    );

    let serve_task = tokio::spawn(async move {
        tokio::select! {
            res = &mut server_fut => {
                match res {
                    Ok(()) => ServerTaskOutcome::Completed,
                    Err(err) => {
                        tracing::error!(error = %err, "rikaito HTTP server exited with error");
                        ServerTaskOutcome::Error(err.to_string())
                    }
                }
            }
            _ = async {
                let _ = timeout_rx.wait_for(|&closed| closed).await;
                tokio::time::sleep(shutdown_timeout).await;
            } => {
                tracing::warn!("rikaito HTTP server graceful shutdown timed out; forcing stop");
                ServerTaskOutcome::ForcedStop
            }
        }
    });

    let lifecycle_log = options.lifecycle_log;
    let on_unexpected_exit = options.on_unexpected_exit;
    let intentional_for_supervisor = Arc::clone(&intentional);
    let supervisor = tokio::spawn(async move {
        let outcome = match serve_task.await {
            Ok(ServerTaskOutcome::Completed | ServerTaskOutcome::ForcedStop) => {
                ServerExitOutcome::Completed
            }
            Ok(ServerTaskOutcome::Error(message)) => ServerExitOutcome::Error(message),
            Err(join_err) => {
                if join_err.is_panic() {
                    let payload = join_err.into_panic();
                    let message = if let Some(message) = payload.downcast_ref::<&str>() {
                        (*message).to_string()
                    } else if let Some(message) = payload.downcast_ref::<String>() {
                        message.clone()
                    } else {
                        "unknown panic".to_string()
                    };
                    ServerExitOutcome::Panic(message)
                } else {
                    ServerExitOutcome::Error("server task cancelled".to_string())
                }
            }
        };
        let expected = intentional_for_supervisor.load(Ordering::SeqCst);
        if let Some(log) = &lifecycle_log {
            let (outcome_label, detail) = match &outcome {
                ServerExitOutcome::Completed => ("completed", None),
                ServerExitOutcome::Error(message) => ("error", Some(message.clone())),
                ServerExitOutcome::Panic(message) => ("panic", Some(message.clone())),
            };
            log.record(
                "http_exited",
                serde_json::json!({
                    "port": port,
                    "session_id": session_id.clone(),
                    "expected": expected,
                    "outcome": outcome_label,
                    "detail": detail,
                }),
            );
        }
        if !expected && let Some(callback) = &on_unexpected_exit {
            callback(ServerExitInfo {
                port,
                session_id,
                outcome,
            });
        }
    });

    Ok(RunningServer {
        addr,
        session,
        shutdown_tx,
        task: Some(supervisor),
        intentional_shutdown: intentional,
    })
}

async fn serve_index(State(state): State<ServerState>) -> Response {
    use axum::response::Html;
    if state.history.is_some() {
        return Html(INDEX_HTML).into_response();
    }
    let (before, rest) = INDEX_HTML.split_once("<!-- history:start -->").unwrap();
    let (_, after) = rest.split_once("<!-- history:end -->").unwrap();
    Html(format!("{before}{after}")).into_response()
}

async fn serve_history_list_page(State(history): State<Option<HistoryStore>>) -> Response {
    if history.is_none() {
        return not_found("session history is disabled");
    }
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        )],
        HISTORY_HTML,
    )
        .into_response()
}

async fn serve_history_detail_page(
    Path(record_id): Path<String>,
    State(history): State<Option<HistoryStore>>,
) -> Response {
    if history.is_none() {
        return not_found("session history is disabled");
    }
    if !store::is_valid_record_id(&record_id) {
        return not_found("session record not found");
    }
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        )],
        HISTORY_HTML,
    )
        .into_response()
}

fn snapshot_event(snapshot: &SessionSnapshot, record_id: Option<&str>) -> Event {
    #[derive(Serialize)]
    struct StateEvent<'a> {
        #[serde(flatten)]
        snapshot: &'a SessionSnapshot,
        record_id: Option<&'a str>,
    }

    Event::default()
        .event("state")
        .json_data(StateEvent {
            snapshot,
            record_id,
        })
        .expect("SessionSnapshot serialization cannot fail")
}

async fn get_events(
    Query(query): Query<ClientQuery>,
    State(state): State<ServerState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let guard = state
        .session
        .register_sse_client_with_id(query.normalized_client_id());
    let rx = state.session.subscribe();
    let record_id = state.session.record_id().map(str::to_owned);
    let updates = futures_util::stream::unfold(
        (WatchStream::new(rx), guard, record_id, false),
        |(mut stream, guard, record_id, finished)| async move {
            if finished {
                return None;
            }
            let snapshot = stream.next().await?;
            let is_closed = snapshot.status == SessionStatus::Closed;
            let event = snapshot_event(&snapshot, record_id.as_deref());
            Some((
                Ok::<Event, Infallible>(event),
                (stream, guard, record_id, is_closed),
            ))
        },
    );

    Sse::new(updates).keep_alive(KeepAlive::default())
}

async fn post_comment(
    State(state): State<ServerState>,
    Json(req): Json<crate::model::CommentRequest>,
) -> impl IntoResponse {
    match state.session.comment(req) {
        Ok(()) => (StatusCode::OK, Json(json!({"ok": true}))),
        Err(error) => (StatusCode::CONFLICT, Json(json!({"error": error}))),
    }
}

#[derive(Deserialize)]
struct Submission {
    #[serde(default)]
    answer_revision: u64,
    #[serde(default)]
    keep_image: bool,
    #[serde(flatten)]
    response: RespondRequest,
    image_png: Option<String>,
}

fn decode_screenshot(encoded: &str) -> Option<Vec<u8>> {
    use base64::prelude::*;
    if encoded.len() > 8 * 1024 * 1024 {
        return None;
    }
    let bytes = BASE64_STANDARD.decode(encoded).ok()?;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(&bytes));
    decoder.set_ignore_text_chunk(true);
    let mut reader = decoder.read_info().ok()?;
    let info = reader.info();
    if info.width > 8192
        || info.height > 8192
        || info.width * info.height > 16_777_216
        || info.animation_control.is_some()
    {
        return None;
    }
    while reader.next_row().ok()?.is_some() {}
    reader.finish().ok()?;
    Some(bytes)
}

#[derive(Deserialize)]
struct AnswerTarget {
    session_id: String,
    turn_id: u64,
    answer_revision: u64,
}

#[derive(Deserialize)]
struct Correction {
    #[serde(flatten)]
    target: AnswerTarget,
    correction: String,
}

async fn post_withdraw(
    State(state): State<ServerState>,
    Json(target): Json<AnswerTarget>,
) -> impl IntoResponse {
    revise_answer(state, target, None)
}

async fn post_correct(
    State(state): State<ServerState>,
    Json(req): Json<Correction>,
) -> impl IntoResponse {
    revise_answer(state, req.target, Some(req.correction))
}

fn revise_answer(
    state: ServerState,
    target: AnswerTarget,
    correction: Option<String>,
) -> impl IntoResponse {
    match state.session.revise_answer(
        &target.session_id,
        target.turn_id,
        target.answer_revision,
        correction,
    ) {
        Ok(()) => (StatusCode::OK, Json(json!({"ok":true}))),
        Err(error) => (StatusCode::CONFLICT, Json(json!({"error":error}))),
    }
}

async fn post_respond(
    State(state): State<ServerState>,
    Json(Submission {
        answer_revision,
        keep_image,
        response: req,
        image_png,
    }): Json<Submission>,
) -> impl IntoResponse {
    if req.session_id != state.session.session_id() {
        return (
            StatusCode::CONFLICT,
            Json(
                json!({ "error": "session_id mismatch: response belongs to a different session" }),
            ),
        );
    }
    let png = if let Some(encoded) = image_png {
        let Some(bytes) = decode_screenshot(&encoded) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(
                    json!({"error":"静止 PNG（6 MiB、各辺8192px、合計16777216画素まで）を指定してください。"}),
                ),
            );
        };
        Some(bytes)
    } else {
        None
    };
    match state
        .session
        .submit_with_image(req, png.as_deref(), answer_revision, keep_image)
    {
        Err(err @ crate::session::SubmitError::ImageStorage) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":err.to_string()})),
        ),
        Ok(()) => (StatusCode::OK, Json(json!({ "ok": true }))),
        Err(err) => (
            StatusCode::CONFLICT,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn get_wait(
    Query(query): Query<WaitQuery>,
    State(state): State<ServerState>,
) -> impl IntoResponse {
    if query.session_id != state.session.session_id() {
        return (
            StatusCode::CONFLICT,
            Json(
                json!({ "error": "session_id mismatch: wait URL belongs to a different session" }),
            ),
        );
    }
    match state.session.wait_for_response(query.turn_id).await {
        Ok(response) => (StatusCode::OK, Json(json!(response))),
        Err(err) => (
            StatusCode::CONFLICT,
            Json(json!({ "error": err.to_string() })),
        ),
    }
}

async fn post_close(
    Query(query): Query<ClientQuery>,
    State(state): State<ServerState>,
) -> impl IntoResponse {
    if query.normalized_session_id() != Some(state.session.session_id()) {
        return (
            StatusCode::CONFLICT,
            Json(
                json!({ "error": "session_id mismatch: close request belongs to a different session" }),
            ),
        );
    }
    state.trigger_close(CloseReason::UserEnded);
    (StatusCode::OK, Json(json!(state.session.snapshot())))
}

async fn post_tab_closing(
    Query(query): Query<ClientQuery>,
    State(state): State<ServerState>,
) -> impl IntoResponse {
    if query.normalized_session_id() != Some(state.session.session_id()) {
        return (StatusCode::ACCEPTED, Json(json!({ "ok": true })));
    }
    let client_id = query.normalized_client_id();
    let ticket = match state
        .session
        .begin_tab_closing(client_id.as_deref(), query.turn_id)
    {
        TabClosingAction::Ignored => {
            return (StatusCode::ACCEPTED, Json(json!({ "ok": true })));
        }
        TabClosingAction::StaleTurnReopenCheck {
            turn_id,
            connect_seq,
            tab_closing_seq,
        } => {
            if let Some(cb) = &state.on_stale_tab_closing {
                cb(turn_id, connect_seq, tab_closing_seq);
            }
            return (StatusCode::ACCEPTED, Json(json!({ "ok": true })));
        }
        TabClosingAction::Scheduled(ticket) => ticket,
    };

    let state_clone = state.clone();
    let mut shutdown_rx = state.shutdown_tx.subscribe();

    tokio::spawn(async move {
        tokio::select! {
            _ = tokio::time::sleep(state_clone.tab_close_grace) => {}
            _ = shutdown_rx.wait_for(|&closed| closed) => return,
        }
        if state_clone
            .session
            .complete_tab_closing(ticket, CloseReason::TabClosed)
        {
            state_clone.finalize_shutdown();
        }
    });

    (StatusCode::ACCEPTED, Json(json!({ "ok": true })))
}

#[derive(Serialize)]
struct SessionsListResponse {
    can_edit_favorites: bool,
    sessions: Vec<SessionListItem>,
}

#[derive(Serialize)]
struct SessionListItem {
    favorite: bool,
    record_id: String,
    session_id: String,
    title: Option<String>,
    status: SessionStatus,
    close_reason: Option<CloseReason>,
    updated_at: i64,
    turn_count: u64,
}

#[derive(Serialize)]
struct SessionDetailResponse {
    record_id: String,
    session_id: String,
    created_at: i64,
    updated_at: i64,
    status: SessionStatus,
    close_reason: Option<CloseReason>,
    turns: Vec<TurnRecord>,
}

#[derive(Deserialize)]
struct FavoriteRequest {
    favorite: bool,
}

async fn post_favorite(
    State(state): State<ServerState>,
    Path(id): Path<String>,
    Json(request): Json<FavoriteRequest>,
) -> StatusCode {
    let Some(history) = state.history else {
        return StatusCode::NOT_FOUND;
    };
    let Some(writer) = history.writer else {
        return StatusCode::NOT_FOUND;
    };
    writer.flush();
    match store::set_favorite(
        &history.sessions_root,
        &id,
        history.ttl_days,
        request.favorite,
    ) {
        Ok(true) => StatusCode::NO_CONTENT,
        Ok(false) => StatusCode::NOT_FOUND,
        Err(err) => {
            tracing::warn!(%err, "failed to save favorite");
            StatusCode::INTERNAL_SERVER_ERROR
        }
    }
}

async fn get_sessions(State(history): State<Option<HistoryStore>>) -> Response {
    let Some(history) = history else {
        return not_found("session history is disabled");
    };
    if let Some(writer) = &history.writer {
        writer.flush();
    }
    let metas = store::list_active_metas(&history.sessions_root, history.ttl_days, store::now_ms());
    let sessions = metas
        .into_iter()
        .map(|meta| SessionListItem {
            favorite: store::is_favorite(&history.sessions_root, &meta.record_id),
            record_id: meta.record_id,
            session_id: meta.session_id,
            title: meta.title,
            status: meta.status,
            close_reason: meta.close_reason,
            updated_at: meta.updated_at,
            turn_count: meta.turn_count,
        })
        .collect();
    (
        StatusCode::OK,
        Json(SessionsListResponse {
            sessions,
            can_edit_favorites: history.writer.is_some(),
        }),
    )
        .into_response()
}

async fn get_reply_image(
    Path((record_id, turn_id)): Path<(String, u64)>,
    State(history): State<Option<HistoryStore>>,
) -> Response {
    let Some(history) = history else {
        return not_found("session history is disabled");
    };
    if let Some(writer) = &history.writer {
        writer.flush();
    }
    let Some(png) = store::load_reply_image(
        &history.sessions_root,
        &record_id,
        turn_id,
        history.ttl_days,
    ) else {
        return not_found("reply image not found");
    };
    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        png,
    )
        .into_response()
}

async fn get_session_detail(
    Path(record_id): Path<String>,
    State(history): State<Option<HistoryStore>>,
) -> Response {
    let Some(history) = history else {
        return not_found("session history is disabled");
    };
    if !store::is_valid_record_id(&record_id) {
        return not_found("session record not found");
    }
    if let Some(writer) = &history.writer {
        writer.flush();
    }
    let Some(loaded) = store::load_unexpired_record(
        &history.sessions_root,
        &record_id,
        history.ttl_days,
        store::now_ms(),
    ) else {
        return not_found("session record not found");
    };
    let body = SessionDetailResponse {
        record_id: loaded.meta.record_id,
        session_id: loaded.meta.session_id,
        created_at: loaded.meta.created_at,
        updated_at: loaded.meta.updated_at,
        status: loaded.meta.status,
        close_reason: loaded.meta.close_reason,
        turns: loaded.turns,
    };
    (StatusCode::OK, Json(body)).into_response()
}

#[cfg(test)]
mod tests;
