//! Dialogue lifecycle shared by full presentations and section updates.
use std::io;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use super::{ActiveServer, ClosedSummary, McpServerState, RikaitoMcp, close_reason_label};
use crate::model::{
    CloseReason, CloseResponse, PresentRequest, SectionUpdate, SessionChoice, SessionStatus,
    StatusResponse,
};
use crate::server::{self, ServerExitInfo, ServerOptions, UnexpectedExitCallback};
use crate::session::{PresentAttempt, PresentOutcome, SessionManager};
use crate::store::{self, SessionMeta};

pub(super) enum Presentation {
    Presented {
        session_id: String,
        turn_id: u64,
        url: String,
        resumed: bool,
    },
    Closed(CloseReason),
    BrowserFailed(String),
}

#[derive(Debug)]
pub(super) enum PresentError {
    StaleUpdate,
    SessionActive,
    PersistenceDisabled,
    RecordUnavailable,
    RecordLock(io::Error),
    Start(io::Error),
    PendingCorrection,
}

impl ActiveServer {
    fn ended(&self) -> bool {
        self.server.session().is_closed() || self.server.is_finished()
    }
}

impl McpServerState {
    fn record_closed(&mut self, summary: ClosedSummary) {
        if self
            .last_closed
            .as_ref()
            .is_none_or(|prev| summary.server_id >= prev.server_id)
        {
            self.last_closed = Some(summary);
        }
    }

    fn reap_ended(&mut self) {
        if self.active.as_ref().is_some_and(ActiveServer::ended) {
            self.take_closed_active(true);
        }
    }

    pub(super) fn take_closed_active(&mut self, respect_uncollected_wait: bool) {
        if let Some(old) = self.active.take() {
            let session = old.server.session();
            if let Some(reason) = browser_close_reason(session.close_reason()) {
                self.closed_by_browser = Some(reason);
            }
            if session.is_closed() || old.server.is_finished() {
                if old.server.is_finished() && !session.is_closed() {
                    // Every intentional shutdown closes the session before the task
                    // ends, so a finished task with an open session means the server died.
                    session.close(CloseReason::ServerDied);
                }
                let summary = ClosedSummary::from_session(old.id, session, CloseReason::AiClosed);
                self.record_closed(summary);
            }
            if !respect_uncollected_wait || !session.has_uncollected_closed_turn() {
                old.server.trigger_shutdown();
            }
        }
    }
}

fn browser_close_reason(reason: Option<CloseReason>) -> Option<CloseReason> {
    match reason {
        Some(reason @ (CloseReason::UserEnded | CloseReason::TabClosed)) => Some(reason),
        _ => None,
    }
}

fn browser_failure(err: &str, url: &str) -> String {
    format!(
        "Failed to open browser automatically ({err}). Please open {url} manually in your browser and call rikaito_present again."
    )
}

impl RikaitoMcp {
    fn open_browser_if_needed(
        &self,
        active: &mut ActiveServer,
        outcome: &PresentOutcome,
    ) -> Result<Option<Duration>, String> {
        if self.no_open {
            return Ok(None);
        }
        let recently_disconnected = outcome.active_clients == 0
            && outcome
                .last_disconnect
                .is_some_and(|t| t.elapsed() < self.reopen_grace);
        let recently_opened = active
            .last_browser_open
            .is_some_and(|t| t.elapsed() < self.reopen_grace);

        if outcome.active_clients > 0 || recently_disconnected || recently_opened {
            let deferred_delay =
                if outcome.had_pending_tab_closing && !outcome.has_non_closing_client {
                    Some(self.tab_close_grace)
                } else if outcome.active_clients == 0 && outcome.last_disconnect.is_some() {
                    let remaining_disconnect = outcome
                        .last_disconnect
                        .and_then(|t| self.reopen_grace.checked_sub(t.elapsed()))
                        .unwrap_or(Duration::ZERO);
                    let remaining_open = active
                        .last_browser_open
                        .and_then(|t| self.reopen_grace.checked_sub(t.elapsed()))
                        .unwrap_or(Duration::ZERO);
                    Some(remaining_disconnect.max(remaining_open))
                } else {
                    None
                };
            return Ok(deferred_delay);
        }

        let url = active.server.url();
        match (self.browser_opener)(&url) {
            Ok(()) => {
                active.last_browser_open = Some(Instant::now());
                Ok(None)
            }
            Err(err) => {
                tracing::warn!(
                    %url,
                    error = %err,
                    "failed to open browser automatically"
                );
                Err(err)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_deferred_browser_open(
        &self,
        server_id: u64,
        turn_id: u64,
        recorded_connect_seq: u64,
        recorded_tab_closing_seq: u64,
        recorded_last_open: Option<Instant>,
        delay: Duration,
        mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
    ) {
        if self.no_open {
            return;
        }
        let state_slot = Arc::clone(&self.state);
        let browser_opener = Arc::clone(&self.browser_opener);
        tokio::spawn(async move {
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = shutdown_rx.wait_for(|&closed| closed) => return,
            }
            let mut guard = state_slot.lock().await;
            let Some(active) = guard.active.as_mut() else {
                return;
            };
            if active.id != server_id || active.server.is_finished() {
                return;
            }
            let snap = active.server.session().snapshot();
            if snap.status != SessionStatus::AwaitingInput || snap.turn_id != turn_id {
                return;
            }
            let (active_clients, current_connect_seq, current_tab_closing_seq) =
                active.server.session().sse_and_tab_closing_status();
            if active_clients > 0
                || current_connect_seq != recorded_connect_seq
                || current_tab_closing_seq != recorded_tab_closing_seq
            {
                return;
            }
            if active.last_browser_open != recorded_last_open {
                return;
            }
            let url = active.server.url();
            match (browser_opener)(&url) {
                Ok(()) => {
                    active.last_browser_open = Some(Instant::now());
                }
                Err(err) => {
                    tracing::warn!(
                        %url,
                        error = %err,
                        "failed to reopen browser after reload grace"
                    );
                    let message = browser_failure(&err, &url);
                    active.server.session().fail_unopened_turn(turn_id, message);
                }
            }
        });
    }

    fn new_session_manager(&self) -> SessionManager {
        match &self.persistence {
            Some(persistence) => SessionManager::with_store(
                Some(self.activity_tx.clone()),
                persistence.writer.clone(),
            ),
            None => SessionManager::with_activity_notifier(self.activity_tx.clone()),
        }
    }

    fn flush_and_sweep_expired(&self, exclude_record_id: Option<&str>) {
        let Some(persistence) = &self.persistence else {
            return;
        };
        persistence.writer.flush();
        store::sweep_expired(
            &persistence.sessions_root,
            persistence.ttl_days,
            store::now_ms(),
            exclude_record_id,
        );
    }

    fn disk_latest_meta(&self) -> Option<SessionMeta> {
        let persistence = self.persistence.as_ref()?;
        persistence.writer.flush();
        store::latest_meta(
            &persistence.sessions_root,
            persistence.ttl_days,
            store::now_ms(),
        )
    }

    fn is_disk_resumable(&self) -> bool {
        let Some(persistence) = &self.persistence else {
            return false;
        };
        let Some(meta) = self.disk_latest_meta() else {
            return false;
        };
        store::resumable(&persistence.sessions_root, &meta.record_id)
    }

    pub(super) fn restore_session(
        &self,
        choice: SessionChoice,
    ) -> Result<Option<SessionManager>, PresentError> {
        let record_id = match choice {
            SessionChoice::Continue | SessionChoice::New => return Ok(None),
            SessionChoice::RecordId(id) => Some(id),
            SessionChoice::Latest => None,
        };
        let persistence = self
            .persistence
            .as_ref()
            .ok_or(PresentError::PersistenceDisabled)?;
        let root = &persistence.sessions_root;
        persistence.writer.flush();
        let id = store::list_active_metas(root, persistence.ttl_days, store::now_ms())
            .into_iter()
            .find(|meta| record_id.as_ref().is_none_or(|id| id == &meta.record_id))
            .ok_or(PresentError::RecordUnavailable)?
            .record_id;
        let file = store::lock_record(root, &id).map_err(|err| match err.kind() {
            io::ErrorKind::NotFound => PresentError::RecordUnavailable,
            _ => PresentError::RecordLock(err),
        })?;
        let record = store::load_record(root, &id)
            .filter(|record| {
                record.meta.record_id == id
                    && !store::is_expired(&record.meta, persistence.ttl_days, store::now_ms())
            })
            .ok_or(PresentError::RecordUnavailable)?;
        Ok(Some(SessionManager::restored(
            persistence.writer.clone(),
            record,
            file,
        )))
    }

    pub(super) async fn start_active_server(
        &self,
        existing_session: Option<SessionManager>,
    ) -> io::Result<ActiveServer> {
        let server_id = self.next_server_id.fetch_add(1, Ordering::Relaxed);
        let state_slot = Arc::clone(&self.state);
        let on_close = Arc::new(move || {
            let state_slot = Arc::clone(&state_slot);
            tokio::spawn(async move {
                let mut guard = state_slot.lock().await;
                if guard.active.as_ref().is_some_and(|s| s.id == server_id) {
                    let old = guard.active.take().expect("active server checked");
                    let session = old.server.session();
                    if let Some(reason) = browser_close_reason(session.close_reason()) {
                        guard.closed_by_browser = Some(reason);
                    }
                    let summary =
                        ClosedSummary::from_session(old.id, session, CloseReason::AiClosed);
                    guard.record_closed(summary);
                }
            });
        });

        let mcp_for_stale = self.clone();
        let on_stale_tab_closing = Arc::new(
            move |turn_id: u64, connect_seq: u64, tab_closing_seq: u64| {
                let mcp = mcp_for_stale.clone();
                tokio::spawn(async move {
                    let (recorded_last_open, shutdown_rx) = {
                        let guard = mcp.state.lock().await;
                        let Some(active) = guard.active.as_ref().filter(|s| s.id == server_id)
                        else {
                            return;
                        };
                        (active.last_browser_open, active.server.subscribe_shutdown())
                    };
                    mcp.spawn_deferred_browser_open(
                        server_id,
                        turn_id,
                        connect_seq,
                        tab_closing_seq,
                        recorded_last_open,
                        mcp.tab_close_grace,
                        shutdown_rx,
                    );
                });
            },
        );

        let mcp_for_exit = self.clone();
        let on_unexpected_exit: UnexpectedExitCallback = Arc::new(move |info| {
            let mcp = mcp_for_exit.clone();
            tokio::spawn(async move {
                mcp.handle_unexpected_server_exit(server_id, info).await;
            });
        });

        let (session, forward_activity) = match existing_session {
            Some(session) => (session, true),
            None => (self.new_session_manager(), false),
        };
        let snap_rx = forward_activity.then(|| session.subscribe());
        let history = self.persistence.as_ref().map(|p| server::HistoryStore {
            sessions_root: p.sessions_root.clone(),
            ttl_days: p.ttl_days,
            writer: Some(p.writer.clone()),
        });
        let server = server::start_local(
            session,
            ServerOptions {
                port: self.preferred_port,
                allowed_hosts: self.allowed_hosts.clone(),
                tab_close_grace: self.tab_close_grace,
                shutdown_timeout: self.shutdown_timeout,
                on_close: Some(on_close),
                on_stale_tab_closing: Some(on_stale_tab_closing),
                history,
                lifecycle_log: self.lifecycle_log(),
                on_unexpected_exit: Some(on_unexpected_exit),
                ..ServerOptions::default()
            },
        )
        .await?;

        if let Some(mut snap_rx) = snap_rx {
            // Keep browser closure protection intact if binding the HTTP listener failed.
            server.session().revive();
            let activity_tx = self.activity_tx.clone();
            let mut shutdown_rx = server.subscribe_shutdown();
            tokio::spawn(async move {
                let _ = snap_rx.borrow_and_update();
                loop {
                    tokio::select! {
                        res = snap_rx.changed() => {
                            if res.is_err() {
                                break;
                            }
                            let _ = snap_rx.borrow_and_update();
                            activity_tx.send_replace(Instant::now());
                        }
                        res = shutdown_rx.changed() => {
                            if res.is_err() || *shutdown_rx.borrow() {
                                break;
                            }
                        }
                    }
                }
            });
        }

        tracing::info!(url = %server.url(), "rikaito HTTP server listening (on-demand)");
        Ok(ActiveServer {
            id: server_id,
            server,
            last_browser_open: None,
        })
    }

    pub(super) async fn handle_unexpected_server_exit(&self, server_id: u64, info: ServerExitInfo) {
        let closed_turn_id = {
            let mut guard = self.state.lock().await;
            let (turn_id, summary) = {
                let Some(active) = guard.active.as_ref() else {
                    return;
                };
                if active.id != server_id || active.server.session().is_closed() {
                    return;
                }
                let session = active.server.session();
                let turn_id = session.status_detail().turn_id;
                session.close(CloseReason::ServerDied);
                let summary =
                    ClosedSummary::from_session(server_id, session, CloseReason::ServerDied);
                (turn_id, summary)
            };
            guard.record_closed(summary);
            turn_id
        };

        if let Some(persistence) = &self.persistence {
            persistence.writer.flush();
        }
        if let Some(log) = &self.lifecycle_log {
            log.record(
                "session_closed",
                serde_json::json!({
                    "reason": "server_died",
                    "session_id": info.session_id,
                    "turn_id": closed_turn_id,
                }),
            );
            if self.exit_on_server_death {
                log.record(
                    "process_exit",
                    serde_json::json!({ "reason": "server_died" }),
                );
            }
        }
        if self.exit_on_server_death {
            std::process::exit(1);
        }
    }

    fn protected_close(&self, state: &McpServerState) -> Option<CloseReason> {
        state.closed_by_browser.or_else(|| {
            let meta = self.disk_latest_meta()?;
            if meta.status == SessionStatus::Closed {
                browser_close_reason(meta.close_reason)
            } else {
                None
            }
        })
    }

    pub(super) async fn present_checked(
        &self,
        request: PresentRequest,
        source: Option<&SectionUpdate>,
    ) -> Result<Presentation, PresentError> {
        let PresentRequest {
            session: mut choice,
            screen,
        } = request;
        let mut guard = self.state.lock().await;
        guard.reap_ended();
        self.flush_and_sweep_expired(
            guard
                .active
                .as_ref()
                .and_then(|a| a.server.session().record_id()),
        );

        let mut resumed = false;
        loop {
            guard.reap_ended();
            // Recheck after every tab-close wait before applying a partial update.
            if let Some(update) = source
                && !guard.active.as_ref().is_some_and(|a| {
                    a.server
                        .session()
                        .matches_turn(&update.session_id, update.turn_id)
                })
            {
                return Err(PresentError::StaleUpdate);
            }
            let active = match &mut guard.active {
                Some(_) if choice != SessionChoice::Continue => {
                    return Err(PresentError::SessionActive);
                }
                Some(active) => active,
                None => {
                    if choice == SessionChoice::Continue
                        && let Some(reason) = self.protected_close(&guard)
                    {
                        return Ok(Presentation::Closed(reason));
                    }
                    // Consume explicit selection once. A retry observes normal closure protection.
                    let restored = self.restore_session(std::mem::take(&mut choice))?;
                    resumed = restored.is_some();
                    let active = self
                        .start_active_server(restored)
                        .await
                        .map_err(PresentError::Start)?;
                    guard.closed_by_browser = None;
                    guard.last_closed = None;
                    guard.active.insert(active)
                }
            };
            let outcome = match active.server.session().present_with_sse(
                screen.clone(),
                false,
                source.map(|u| u.turn_id),
            ) {
                PresentAttempt::Presented(outcome) => {
                    if resumed {
                        self.record_activity();
                    }
                    outcome
                }
                PresentAttempt::PendingCorrection(_) => {
                    return Err(PresentError::PendingCorrection);
                }
                PresentAttempt::Closed(_) => {
                    guard.take_closed_active(true);
                    continue;
                }
                PresentAttempt::PendingTabClosing(_) => {
                    let session = active.server.session().clone();
                    let shutdown_rx = active.server.subscribe_shutdown();
                    drop(guard);
                    session.wait_for_tab_closing_resolution(shutdown_rx).await;
                    guard = self.state.lock().await;
                    continue;
                }
            };
            if active.ended() {
                guard.take_closed_active(false);
                continue;
            }
            let opened = self.open_browser_if_needed(active, &outcome);
            if active.ended() {
                guard.take_closed_active(false);
                continue;
            }
            let turn_id = outcome.turn_id;
            match opened {
                Err(err) => {
                    let url = active.server.url();
                    active.server.session().abort_unopened_turn(turn_id);
                    return Ok(Presentation::BrowserFailed(browser_failure(&err, &url)));
                }
                Ok(Some(delay)) => self.spawn_deferred_browser_open(
                    active.id,
                    turn_id,
                    outcome.connect_seq,
                    outcome.tab_closing_seq,
                    active.last_browser_open,
                    delay,
                    active.server.subscribe_shutdown(),
                ),
                Ok(None) => {}
            }
            return Ok(Presentation::Presented {
                session_id: active.server.session().session_id().to_owned(),
                turn_id,
                url: active.server.url(),
                resumed,
            });
        }
    }

    pub(super) async fn close_dialogue(&self) -> CloseResponse {
        self.record_activity();
        let active = {
            let mut guard = self.state.lock().await;
            if let Some(active) = guard.active.take() {
                let session = active.server.session();
                let still_running = !session.is_closed() && !active.server.is_finished();
                session.close(CloseReason::AiClosed);
                if let Some(reason) = browser_close_reason(session.close_reason()) {
                    guard.closed_by_browser = Some(reason);
                } else {
                    guard.closed_by_browser = None;
                }
                let summary =
                    ClosedSummary::from_session(active.id, session, CloseReason::AiClosed);
                guard.record_closed(summary);
                Some((active, still_running))
            } else {
                None
            }
        };
        let was_active = if let Some((mut active, still_running)) = active {
            active.server.close_and_wait(CloseReason::AiClosed).await;
            still_running
        } else {
            if let Some(persistence) = &self.persistence {
                persistence.writer.flush();
            }
            false
        };

        CloseResponse {
            closed: true,
            was_active,
        }
    }

    pub(super) async fn dialogue_status(&self) -> StatusResponse {
        let guard = self.state.lock().await;
        if let Some(active) = guard.active.as_ref() {
            let session = active.server.session();
            let detail = session.status_detail();
            let session_id = Some(session.session_id().to_string());
            if detail.status == SessionStatus::Closed || active.server.is_finished() {
                StatusResponse {
                    active: false,
                    session_id,
                    status: SessionStatus::Closed,
                    turn_id: detail.turn_id,
                    title: detail.title,
                    url: None,
                    connected_clients: 0,
                    close_reason: Some(detail.close_reason.unwrap_or(CloseReason::AiClosed)),
                    elapsed_seconds: detail.status_updated_at.elapsed().as_secs(),
                    resumable: self.is_disk_resumable(),
                }
            } else {
                let (connected_clients, _) = session.sse_status();
                StatusResponse {
                    active: true,
                    session_id,
                    status: detail.status,
                    turn_id: detail.turn_id,
                    title: detail.title,
                    url: Some(active.server.url()),
                    connected_clients,
                    close_reason: detail.close_reason,
                    elapsed_seconds: detail.status_updated_at.elapsed().as_secs(),
                    resumable: false,
                }
            }
        } else if let Some(closed) = guard.last_closed.as_ref() {
            StatusResponse {
                active: false,
                session_id: Some(closed.session_id.clone()),
                status: SessionStatus::Closed,
                turn_id: closed.turn_id,
                title: closed.title.clone(),
                url: None,
                connected_clients: 0,
                close_reason: Some(closed.reason),
                elapsed_seconds: closed.closed_at.elapsed().as_secs(),
                resumable: self.is_disk_resumable(),
            }
        } else if let Some(persistence) = &self.persistence
            && let Some(meta) = self.disk_latest_meta()
        {
            let resumable = store::resumable(&persistence.sessions_root, &meta.record_id);
            StatusResponse {
                active: false,
                session_id: Some(meta.session_id),
                status: meta.status,
                turn_id: meta.turn_id,
                title: meta.title,
                url: None,
                connected_clients: 0,
                close_reason: meta.close_reason,
                elapsed_seconds: 0,
                resumable,
            }
        } else {
            StatusResponse {
                active: false,
                session_id: None,
                status: SessionStatus::Idle,
                turn_id: 0,
                title: None,
                url: None,
                connected_clients: 0,
                close_reason: None,
                elapsed_seconds: self.started_at.elapsed().as_secs(),
                resumable: false,
            }
        }
    }

    pub async fn shutdown(&self) {
        self.shutdown_with_reason(CloseReason::AiClosed).await;
    }

    pub async fn shutdown_with_reason(&self, reason: CloseReason) {
        let reason_label = close_reason_label(reason);
        let active = {
            let mut guard = self.state.lock().await;
            guard.closed_by_browser = None;
            if let Some(active) = guard.active.take() {
                let session = active.server.session();
                session.close(reason);
                let summary = ClosedSummary::from_session(active.id, session, reason);
                let session_id = summary.session_id.clone();
                let turn_id = summary.turn_id;
                guard.record_closed(summary);
                Some((active, session_id, turn_id))
            } else {
                None
            }
        };
        if let Some((mut active, session_id, turn_id)) = active {
            if let Some(log) = &self.lifecycle_log {
                log.record(
                    "session_closed",
                    serde_json::json!({
                        "reason": reason_label,
                        "session_id": session_id,
                        "turn_id": turn_id,
                    }),
                );
            }
            active.server.close_and_wait(reason).await;
        }
        if let Some(persistence) = &self.persistence {
            persistence.writer.flush();
        }
        if let Some(log) = &self.lifecycle_log {
            log.record(
                "process_exit",
                serde_json::json!({ "reason": reason_label }),
            );
        }
    }

    pub(super) async fn active_session(&self) -> Option<(SessionManager, String)> {
        let guard = self.state.lock().await;
        guard
            .active
            .as_ref()
            .filter(|a| !a.server.session().is_closed() && !a.server.is_finished())
            .map(|a| (a.server.session().clone(), a.server.url()))
    }
}
