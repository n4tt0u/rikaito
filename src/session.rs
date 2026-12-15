use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use tokio::sync::watch;

static NEXT_SESSION_SEQ: AtomicU64 = AtomicU64::new(1);

fn generate_session_id() -> String {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = NEXT_SESSION_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{pid}-{nanos:x}-{seq}")
}

use crate::model::{
    AnsweredQuestion, CloseReason, CommentRequest, CommentThread, DrawShape, FigureDrawing,
    PageDrawing, RespondRequest, ScreenPayload, SessionSnapshot, SessionStatus, UserResponse,
    WaitResponse,
};
use crate::store::{LoadedRecord, META_VERSION, SessionMeta, StoreWriter, TurnRecord, now_ms};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmitError {
    NotAwaitingInput,
    TurnMismatch { expected: u64, actual: u64 },
    InvalidAnswer,
    InvalidDrawing,
    ImageStorage,
}

impl fmt::Display for SubmitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAwaitingInput => write!(f, "session is not currently accepting user input"),
            Self::TurnMismatch { expected, actual } => {
                write!(f, "turn_id mismatch: expected {expected}, got {actual}")
            }
            Self::ImageStorage => write!(
                f,
                "画像を保存できません。保存設定と空き容量を確認してください。"
            ),
            Self::InvalidAnswer => write!(f, "answer does not match the question"),
            Self::InvalidDrawing => write!(f, "drawings are not valid for the current screen"),
        }
    }
}

impl std::error::Error for SubmitError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WaitError {
    NotAwaitingInput,
    TurnMismatch { expected: u64, actual: u64 },
    BrowserOpenFailed(String),
}

impl fmt::Display for WaitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotAwaitingInput => write!(f, "session is not awaiting input for this turn"),
            Self::TurnMismatch { expected, actual } => {
                write!(f, "turn_id mismatch: expected {expected}, got {actual}")
            }
            Self::BrowserOpenFailed(message) => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for WaitError {}

#[derive(Debug, Clone)]
pub struct SessionStatusDetail {
    pub status: SessionStatus,
    pub turn_id: u64,
    pub title: Option<String>,
    pub close_reason: Option<CloseReason>,
    pub status_updated_at: Instant,
}

#[derive(PartialEq)]
enum WaitDelivery {
    Pending,
    Comment,
    Submitted,
}

struct SessionState {
    updated_from: Option<u64>,
    session_id: Arc<str>,
    status: SessionStatus,
    turn_id: u64,
    screen: Option<ScreenPayload>,
    threads: Vec<CommentThread>,
    responses: BTreeMap<u64, UserResponse>,
    close_reason: Option<CloseReason>,
    aborted_turn_error: Option<(u64, String)>,
    answer_revision: u64,
    withdrawn: Option<UserResponse>,
    pending_correction: bool,
    wait_delivery: WaitDelivery,
    progress: Option<String>,
    closed_awaiting_turn: Option<u64>,
    status_updated_at: Instant,
}

impl SessionState {
    fn initial(session_id: Arc<str>) -> Self {
        Self {
            session_id,
            updated_from: None,
            status: SessionStatus::Idle,
            turn_id: 0,
            screen: None,
            responses: BTreeMap::new(),
            threads: vec![],
            close_reason: None,
            aborted_turn_error: None,
            answer_revision: 0,
            withdrawn: None,
            pending_correction: false,
            wait_delivery: WaitDelivery::Pending,
            progress: None,
            closed_awaiting_turn: None,
            status_updated_at: Instant::now(),
        }
    }

    fn mark_closed(&mut self, reason: CloseReason) {
        if self.status == SessionStatus::AwaitingInput
            || (self.status == SessionStatus::Submitted
                && (self.wait_delivery != WaitDelivery::Submitted || self.pending_correction))
        {
            self.closed_awaiting_turn = Some(self.turn_id);
        }
        self.withdrawn = None;
        self.progress = None;
        self.status = SessionStatus::Closed;
        self.close_reason = Some(reason);
    }

    fn snapshot(&self) -> SessionSnapshot {
        SessionSnapshot {
            answer_revision: self.answer_revision,
            withdrawn: self.withdrawn.clone(),
            updated_from: self.updated_from,
            answer_delivered: self.wait_delivery == WaitDelivery::Submitted,
            progress: self.progress.clone(),
            response: self.responses.get(&self.turn_id).cloned(),
            threads: self.threads.clone(),
            session_id: self.session_id.to_string(),
            status: self.status,
            turn_id: self.turn_id,
            screen: self.screen.clone(),
        }
    }

    fn status_detail(&self) -> SessionStatusDetail {
        SessionStatusDetail {
            status: self.status,
            turn_id: self.turn_id,
            title: self.screen.as_ref().map(|s| s.title.clone()),
            close_reason: self.close_reason,
            status_updated_at: self.status_updated_at,
        }
    }
}

struct SseState {
    active_named_clients: HashMap<String, usize>,
    closing_named_clients: HashSet<String>,
    anonymous_active_clients: usize,
    pending_anon_tab_close_disconnects: usize,
    last_disconnect: Option<Instant>,
    connect_seq: u64,
    tab_closing_seq: u64,
    tab_closing_pending: bool,
}

impl SseState {
    fn active_clients(&self) -> usize {
        self.active_named_clients.values().sum::<usize>() + self.anonymous_active_clients
    }

    fn has_non_closing_client(&self) -> bool {
        let healthy_named = self
            .active_named_clients
            .iter()
            .any(|(id, &count)| count > 0 && !self.closing_named_clients.contains(id));
        let healthy_anon = self.anonymous_active_clients > self.pending_anon_tab_close_disconnects;
        healthy_named || healthy_anon
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TabClosingTicket {
    turn_id: u64,
    connect_seq: u64,
    tab_closing_seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabClosingAction {
    Ignored,
    Scheduled(TabClosingTicket),
    /// A tab closed while displaying an earlier turn (`reported_turn_id < state.turn_id`),
    /// and no healthy non-closing tab remains to show the newer `AwaitingInput` turn.
    StaleTurnReopenCheck {
        turn_id: u64,
        connect_seq: u64,
        tab_closing_seq: u64,
    },
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PresentOutcome {
    pub turn_id: u64,
    pub active_clients: usize,
    pub connect_seq: u64,
    pub last_disconnect: Option<Instant>,
    pub tab_closing_seq: u64,
    pub had_pending_tab_closing: bool,
    pub has_non_closing_client: bool,
}

pub(crate) enum PresentAttempt {
    Presented(PresentOutcome),
    Closed(ScreenPayload),
    PendingTabClosing(ScreenPayload),
    PendingCorrection(ScreenPayload),
}

pub struct SseClientGuard {
    sse: Arc<Mutex<SseState>>,
    client_id: Option<String>,
}

impl Drop for SseClientGuard {
    fn drop(&mut self) {
        let mut sse = self.sse.lock().expect("sse state lock poisoned");
        if let Some(id) = &self.client_id {
            if let Some(count) = sse.active_named_clients.get_mut(id) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    sse.active_named_clients.remove(id);
                    sse.closing_named_clients.remove(id);
                }
            }
        } else {
            sse.anonymous_active_clients = sse.anonymous_active_clients.saturating_sub(1);
            sse.pending_anon_tab_close_disconnects = sse
                .pending_anon_tab_close_disconnects
                .saturating_sub(1)
                .min(sse.anonymous_active_clients);
        }
        if sse.active_clients() == 0 {
            sse.last_disconnect = Some(Instant::now());
        }
    }
}

#[derive(Clone)]
struct ManagerStore {
    writer: StoreWriter,
    record_id: String,
    created_at: i64,
    inner: Arc<Mutex<ManagerStoreInner>>,
}

struct ManagerStoreInner {
    owner: Option<crate::store::RecordOwner>,
    last_close_reason: Option<CloseReason>,
    turn_count: u64,
    persisted_turns: HashSet<u64>,
}

#[derive(Clone)]
pub struct SessionManager {
    session_id: Arc<str>,
    state: Arc<Mutex<SessionState>>,
    tx: watch::Sender<SessionSnapshot>,
    sse: Arc<Mutex<SseState>>,
    sse_activity_tx: watch::Sender<u64>,
    closed_collected_tx: watch::Sender<bool>,
    activity_tx: Option<watch::Sender<Instant>>,
    store: Option<ManagerStore>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self::new_inner(None, None)
    }

    pub fn with_activity_notifier(activity_tx: watch::Sender<Instant>) -> Self {
        Self::new_inner(Some(activity_tx), None)
    }

    pub fn with_store(activity_tx: Option<watch::Sender<Instant>>, writer: StoreWriter) -> Self {
        Self::new_inner(activity_tx, Some(writer))
    }

    pub(crate) fn restored(writer: StoreWriter, loaded: LoadedRecord, file: std::fs::File) -> Self {
        let session_id: Arc<str> = Arc::from(generate_session_id());
        let LoadedRecord { meta, turns } = loaded;

        let mut state = SessionState::initial(Arc::clone(&session_id));
        state.status = meta.status;
        state.close_reason = meta.close_reason;
        state.turn_id = meta.turn_id;

        if let Some(current_turn) = turns.iter().find(|t| t.turn_id == meta.turn_id) {
            state.screen = current_turn.screen.clone();
            state.threads = current_turn.threads.clone();
        }

        let mut persisted_turns = HashSet::with_capacity(turns.len() + 1);
        for turn in turns {
            persisted_turns.insert(turn.turn_id);
            if let Some(response) = turn.response {
                state.responses.insert(turn.turn_id, response);
            }
        }
        persisted_turns.insert(meta.turn_id);

        let owner = writer.owner(file);
        let store = ManagerStore {
            writer,
            record_id: meta.record_id,
            created_at: meta.created_at,
            inner: Arc::new(Mutex::new(ManagerStoreInner {
                owner: Some(owner),
                last_close_reason: meta.last_close_reason,
                turn_count: meta.turn_count,
                persisted_turns,
            })),
        };

        Self::from_state(session_id, state, None, Some(store))
    }

    fn new_inner(activity_tx: Option<watch::Sender<Instant>>, writer: Option<StoreWriter>) -> Self {
        let session_id: Arc<str> = Arc::from(generate_session_id());
        let initial = SessionState::initial(Arc::clone(&session_id));
        let store = writer.and_then(|writer| {
            let owner = writer.new_owner(&session_id)?;
            Some(ManagerStore {
                writer,
                record_id: session_id.to_string(),
                created_at: now_ms(),
                inner: Arc::new(Mutex::new(ManagerStoreInner {
                    owner: Some(owner),
                    last_close_reason: None,
                    turn_count: 0,
                    persisted_turns: HashSet::new(),
                })),
            })
        });
        Self::from_state(session_id, initial, activity_tx, store)
    }

    fn from_state(
        session_id: Arc<str>,
        initial: SessionState,
        activity_tx: Option<watch::Sender<Instant>>,
        store: Option<ManagerStore>,
    ) -> Self {
        let (tx, _) = watch::channel(initial.snapshot());
        let (sse_activity_tx, _) = watch::channel(0u64);
        let (closed_collected_tx, _) = watch::channel(false);
        Self {
            session_id,
            state: Arc::new(Mutex::new(initial)),
            tx,
            sse: Arc::new(Mutex::new(SseState {
                active_named_clients: HashMap::new(),
                closing_named_clients: HashSet::new(),
                anonymous_active_clients: 0,
                pending_anon_tab_close_disconnects: 0,
                last_disconnect: None,
                connect_seq: 0,
                tab_closing_seq: 0,
                tab_closing_pending: false,
            })),
            sse_activity_tx,
            closed_collected_tx,
            activity_tx,
            store,
        }
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn record_id(&self) -> Option<&str> {
        self.store.as_ref().map(|s| s.record_id.as_str())
    }

    pub fn last_close_reason(&self) -> Option<CloseReason> {
        self.store.as_ref().and_then(|s| {
            s.inner
                .lock()
                .expect("store lock poisoned")
                .last_close_reason
        })
    }

    fn persist_locked(&self, state: &SessionState) {
        let Some(store) = &self.store else {
            return;
        };
        let (turn_count, last_close_reason) = {
            let mut inner = store.inner.lock().expect("store lock poisoned");
            if inner.owner.is_none() {
                return;
            }
            if inner.persisted_turns.insert(state.turn_id) {
                inner.turn_count += 1;
            }
            (inner.turn_count, inner.last_close_reason)
        };
        let turn = TurnRecord {
            turn_id: state.turn_id,
            screen: state.screen.clone(),
            threads: state.threads.clone(),
            response: state.responses.get(&state.turn_id).cloned(),
        };
        let meta = SessionMeta {
            version: META_VERSION,
            record_id: store.record_id.clone(),
            session_id: state.session_id.to_string(),
            created_at: store.created_at,
            updated_at: now_ms(),
            status: state.status,
            close_reason: state.close_reason,
            turn_id: state.turn_id,
            title: state.screen.as_ref().map(|s| s.title.clone()),
            turn_count,
            last_close_reason,
        };
        store.writer.write_turn(&meta, &turn);
        if state.status == SessionStatus::Closed {
            store.inner.lock().unwrap().owner.take();
        }
    }

    fn flush_store(&self) {
        if let Some(store) = &self.store {
            store.writer.flush();
        }
    }

    pub fn status_detail(&self) -> SessionStatusDetail {
        self.state
            .lock()
            .expect("session state lock poisoned")
            .status_detail()
    }

    fn touch_activity(&self, state: &mut SessionState) {
        let now = Instant::now();
        state.status_updated_at = now;
        if let Some(tx) = &self.activity_tx {
            tx.send_replace(now);
        }
    }

    pub fn state_updated_at(&self) -> Instant {
        self.state
            .lock()
            .expect("session state lock poisoned")
            .status_updated_at
    }

    pub fn snapshot(&self) -> SessionSnapshot {
        self.state
            .lock()
            .expect("session state lock poisoned")
            .snapshot()
    }

    pub fn is_closed(&self) -> bool {
        self.state
            .lock()
            .expect("session state lock poisoned")
            .status
            == SessionStatus::Closed
    }

    pub fn close_reason(&self) -> Option<CloseReason> {
        self.state
            .lock()
            .expect("session state lock poisoned")
            .close_reason
    }

    pub fn subscribe(&self) -> watch::Receiver<SessionSnapshot> {
        self.tx.subscribe()
    }

    pub fn register_sse_client(&self) -> SseClientGuard {
        self.register_sse_client_with_id(None)
    }

    pub fn register_sse_client_with_id(&self, client_id: Option<String>) -> SseClientGuard {
        let mut sse = self.sse.lock().expect("sse state lock poisoned");
        if let Some(id) = &client_id {
            *sse.active_named_clients.entry(id.clone()).or_insert(0) += 1;
            sse.closing_named_clients.remove(id);
        } else {
            sse.anonymous_active_clients += 1;
        }
        sse.connect_seq += 1;
        sse.tab_closing_pending = false;
        drop(sse);
        self.sse_activity_tx.send_modify(|seq| *seq += 1);
        SseClientGuard {
            sse: Arc::clone(&self.sse),
            client_id,
        }
    }

    pub(crate) fn has_pending_tab_closing_without_healthy_client(&self) -> bool {
        let state = self.state.lock().expect("session state lock poisoned");
        if state.status == SessionStatus::Closed {
            return false;
        }
        let sse = self.sse.lock().expect("sse state lock poisoned");
        sse.tab_closing_pending && !sse.has_non_closing_client()
    }

    pub(crate) async fn wait_for_tab_closing_resolution(
        &self,
        mut shutdown_rx: watch::Receiver<bool>,
    ) {
        let mut state_rx = self.tx.subscribe();
        let mut sse_rx = self.sse_activity_tx.subscribe();
        loop {
            if !self.has_pending_tab_closing_without_healthy_client() || *shutdown_rx.borrow() {
                return;
            }
            let _ = state_rx.borrow_and_update();
            let _ = sse_rx.borrow_and_update();
            if !self.has_pending_tab_closing_without_healthy_client() || *shutdown_rx.borrow() {
                return;
            }
            tokio::select! {
                res = state_rx.changed() => {
                    if res.is_err() {
                        return;
                    }
                }
                res = sse_rx.changed() => {
                    if res.is_err() {
                        return;
                    }
                }
                res = shutdown_rx.changed() => {
                    if res.is_err() || *shutdown_rx.borrow() {
                        return;
                    }
                }
            }
        }
    }

    pub fn sse_status(&self) -> (usize, u64) {
        let sse = self.sse.lock().expect("sse state lock poisoned");
        (sse.active_clients(), sse.connect_seq)
    }

    pub(crate) fn sse_and_tab_closing_status(&self) -> (usize, u64, u64) {
        let sse = self.sse.lock().expect("sse state lock poisoned");
        (sse.active_clients(), sse.connect_seq, sse.tab_closing_seq)
    }

    pub fn has_uncollected_closed_turn(&self) -> bool {
        let state = self.state.lock().expect("session state lock poisoned");
        state.closed_awaiting_turn.is_some()
    }

    pub fn subscribe_closed_collected(&self) -> watch::Receiver<bool> {
        self.closed_collected_tx.subscribe()
    }

    /// Presents a new screen and returns its assigned `turn_id`.
    /// Returns `Err(screen)` without mutating state if the session is already `Closed`.
    pub fn present(&self, screen: ScreenPayload) -> Result<u64, ScreenPayload> {
        match self.present_with_sse(screen, true, None) {
            PresentAttempt::Presented(outcome) => Ok(outcome.turn_id),
            PresentAttempt::PendingCorrection(screen)
            | PresentAttempt::Closed(screen)
            | PresentAttempt::PendingTabClosing(screen) => Err(screen),
        }
    }

    pub(crate) fn matches_turn(&self, session_id: &str, turn_id: u64) -> bool {
        self.session_id() == session_id
            && self
                .state
                .lock()
                .expect("session state lock poisoned")
                .turn_id
                == turn_id
    }

    pub(crate) fn updated_screen(
        &self,
        update: &crate::model::SectionUpdate,
    ) -> Result<ScreenPayload, &'static str> {
        let state = self.state.lock().expect("session state lock poisoned");
        if self.session_id() != update.session_id
            || state.turn_id != update.turn_id
            || state.status != SessionStatus::Submitted
            || state.wait_delivery != WaitDelivery::Submitted
        {
            return Err("section update requires the current collected submission");
        }
        let mut screen = state.screen.clone().ok_or("missing screen")?;
        let section = screen
            .sections
            .iter_mut()
            .find(|s| s.id == update.section_id)
            .ok_or("unknown section ID")?;
        section.html.clone_from(&update.html);
        Ok(screen)
    }

    pub(crate) fn present_with_sse(
        &self,
        screen: ScreenPayload,
        allow_during_tab_closing: bool,
        updated_from: Option<u64>,
    ) -> PresentAttempt {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if state.status == SessionStatus::Closed {
            return PresentAttempt::Closed(screen);
        }
        let sse = self.sse.lock().expect("sse state lock poisoned");
        if !allow_during_tab_closing && sse.tab_closing_pending && !sse.has_non_closing_client() {
            return PresentAttempt::PendingTabClosing(screen);
        }
        if state.pending_correction {
            return PresentAttempt::PendingCorrection(screen);
        }
        if state.turn_id > 0 {
            self.persist_locked(&state);
        }
        state.turn_id += 1;
        state.answer_revision = 0;
        state.withdrawn = None;
        state.updated_from = updated_from;
        state.threads.clear();
        state.wait_delivery = WaitDelivery::Pending;
        state.progress = None;
        state.status = SessionStatus::AwaitingInput;
        state.screen = Some(screen);
        state.aborted_turn_error = None;
        self.touch_activity(&mut state);
        let outcome = PresentOutcome {
            turn_id: state.turn_id,
            active_clients: sse.active_clients(),
            connect_seq: sse.connect_seq,
            last_disconnect: sse.last_disconnect,
            tab_closing_seq: sse.tab_closing_seq,
            had_pending_tab_closing: sse.tab_closing_pending,
            has_non_closing_client: sse.has_non_closing_client(),
        };
        drop(sse);
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
        PresentAttempt::Presented(outcome)
    }

    /// Records a browser `pagehide` tab-closing notification and returns the action to take.
    /// Each scheduled ticket increments the monotonic `tab_closing_seq` so older timers cannot
    /// shorten a later tab's reload grace period. Stale notifications from an earlier turn
    /// (`turn_id < state.turn_id`) never close the newer turn, and trigger a deferred reopen
    /// check if no healthy non-closing tab remains to display the newer `AwaitingInput` turn.
    pub fn begin_tab_closing(
        &self,
        client_id: Option<&str>,
        reported_turn_id: Option<u64>,
    ) -> TabClosingAction {
        let state = self.state.lock().expect("session state lock poisoned");
        if state.status == SessionStatus::Closed {
            return TabClosingAction::Ignored;
        }
        let mut sse = self.sse.lock().expect("sse state lock poisoned");
        if let Some(reported_turn) = reported_turn_id
            && reported_turn < state.turn_id
        {
            if let Some(id) = client_id
                && sse.active_named_clients.contains_key(id)
            {
                sse.closing_named_clients.insert(id.to_string());
            }
            if state.status == SessionStatus::AwaitingInput && !sse.has_non_closing_client() {
                return TabClosingAction::StaleTurnReopenCheck {
                    turn_id: state.turn_id,
                    connect_seq: sse.connect_seq,
                    tab_closing_seq: sse.tab_closing_seq,
                };
            }
            return TabClosingAction::Ignored;
        }
        sse.tab_closing_seq += 1;
        sse.tab_closing_pending = true;
        if let Some(id) = client_id {
            if sse.active_named_clients.contains_key(id) {
                sse.closing_named_clients.insert(id.to_string());
            }
        } else if sse.anonymous_active_clients > 0 {
            sse.pending_anon_tab_close_disconnects =
                (sse.pending_anon_tab_close_disconnects + 1).min(sse.anonymous_active_clients);
        }
        TabClosingAction::Scheduled(TabClosingTicket {
            turn_id: state.turn_id,
            connect_seq: sse.connect_seq,
            tab_closing_seq: sse.tab_closing_seq,
        })
    }

    /// Atomically closes the session after the tab-closing grace period if no newer
    /// `/api/tab-closing` notification, SSE connection, or turn presentation occurred.
    pub fn complete_tab_closing(&self, ticket: TabClosingTicket, reason: CloseReason) -> bool {
        let mut state = self.state.lock().expect("session state lock poisoned");
        let mut sse = self.sse.lock().expect("sse state lock poisoned");
        if sse.tab_closing_seq != ticket.tab_closing_seq {
            return false;
        }
        sse.tab_closing_pending = false;
        sse.closing_named_clients.clear();
        sse.pending_anon_tab_close_disconnects = 0;
        if state.status == SessionStatus::Closed {
            drop(sse);
            drop(state);
            self.flush_store();
            return false;
        }
        if sse.active_clients() == 0
            && sse.connect_seq == ticket.connect_seq
            && state.turn_id == ticket.turn_id
        {
            state.mark_closed(reason);
            self.touch_activity(&mut state);
            self.persist_locked(&state);
            drop(sse);
            self.tx.send_replace(state.snapshot());
            drop(state);
            self.sse_activity_tx.send_modify(|seq| *seq += 1);
            self.flush_store();
            return true;
        }
        drop(sse);
        drop(state);
        self.sse_activity_tx.send_modify(|seq| *seq += 1);
        false
    }

    /// Reverts `turn_id` to `Idle` and clears `screen` when the browser could not be opened.
    pub fn abort_unopened_turn(&self, turn_id: u64) -> bool {
        self.reset_unopened_turn(turn_id, None)
    }

    /// Reverts `turn_id` to `Idle`, clears `screen`, and records an error message so any
    /// waiting CLI client wakes immediately with manual-open guidance.
    pub fn fail_unopened_turn(&self, turn_id: u64, message: String) -> bool {
        self.reset_unopened_turn(turn_id, Some(message))
    }

    fn reset_unopened_turn(&self, turn_id: u64, error: Option<String>) -> bool {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if state.status != SessionStatus::AwaitingInput || state.turn_id != turn_id {
            return false;
        }
        state.status = SessionStatus::Idle;
        state.screen = None;
        state.threads.clear();
        if let Some(message) = error {
            state.aborted_turn_error = Some((turn_id, message));
        }
        self.touch_activity(&mut state);
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
        true
    }

    /// Transitions the session to `Closed`, preserving the current screen for read-only viewing.
    /// Returns `true` on the first transition and `false` if already closed.
    pub fn close(&self, reason: CloseReason) -> bool {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if state.status == SessionStatus::Closed {
            drop(state);
            self.flush_store();
            return false;
        }
        state.mark_closed(reason);
        self.touch_activity(&mut state);
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
        drop(state);
        self.flush_store();
        true
    }

    pub(crate) fn revive(&self) {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if state.status != SessionStatus::Closed {
            return;
        }

        if let Some(store) = &self.store {
            let mut inner = store.inner.lock().expect("store lock poisoned");
            // A closed manager cannot reuse its stale snapshot after handing off ownership.
            if inner.owner.is_none() {
                return;
            }
            inner.last_close_reason = state.close_reason;
        }
        state.close_reason = None;
        state.status = SessionStatus::Idle;
        state.pending_correction = false;
        state.closed_awaiting_turn = None;
        self.touch_activity(&mut state);
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
    }

    pub fn comment(&self, req: CommentRequest) -> Result<(), &'static str> {
        self.append_message(req, false)
    }

    pub fn reply(&self, req: CommentRequest) -> Result<(), &'static str> {
        self.append_message(req, true)
    }

    fn append_message(&self, req: CommentRequest, reply: bool) -> Result<(), &'static str> {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if req.session_id != self.session_id()
            || req.turn_id != state.turn_id
            || !(state.status == SessionStatus::AwaitingInput
                || reply && state.status == SessionStatus::Submitted)
        {
            return Err("This screen is no longer accepting messages");
        }
        if req.message.trim().is_empty() || (req.revision % 2 == 1) != reply {
            return Err("Invalid comment");
        }
        if req.drawing.is_some() && req.page_drawing.is_some() {
            return Err("Invalid comment");
        }
        // A drawing anchor is validated and normalized the way a
        // submitted drawing is, so thread identity compares the stored
        // (quantized, corner-normalized) shape data on both sides:
        // everyone who answers a drawing comment copies the stored
        // anchor from the wait result.
        let drawing = match req.drawing {
            Some(raw) => {
                if req.quote.trim().is_empty() {
                    return Err("Invalid comment");
                }
                match normalize_comment_drawing(raw, state.screen.as_ref()) {
                    Some(drawing) => Some(drawing),
                    None => return Err("Invalid comment"),
                }
            }
            None => None,
        };
        let page_drawing = match req.page_drawing {
            Some(raw) => {
                if req.quote.trim().is_empty() {
                    return Err("Invalid comment");
                }
                let mut total_points = 0usize;
                match normalize_page_drawing(raw, &mut total_points) {
                    Some(page_drawing) => Some(page_drawing),
                    None => return Err("Invalid comment"),
                }
            }
            None => None,
        };
        if drawing.is_none()
            && page_drawing.is_none()
            && (req.start >= req.end || req.quote.trim().is_empty())
        {
            return Err("Invalid comment");
        }
        let anchored = drawing.is_some() || page_drawing.is_some();
        let thread = state.threads.iter_mut().find(|t| {
            if let Some(drawing) = &drawing {
                t.drawing.as_ref() == Some(drawing) && t.page_drawing.is_none()
            } else if let Some(page_drawing) = &page_drawing {
                // Page-drawing thread identity is the normalized shapes only;
                // ref_width / ref_height are metadata and may differ across views.
                t.drawing.is_none()
                    && t.page_drawing
                        .as_ref()
                        .is_some_and(|existing| existing.shapes == page_drawing.shapes)
            } else {
                t.drawing.is_none()
                    && t.page_drawing.is_none()
                    && t.start == req.start
                    && t.end == req.end
                    && t.quote == req.quote
            }
        });
        match thread {
            Some(t) if t.messages.len() == req.revision => t.messages.push(req.message),
            Some(t) if t.messages.get(req.revision) == Some(&req.message) => return Ok(()),
            None if req.revision == 0 => state.threads.push(CommentThread {
                start: if anchored { 0 } else { req.start },
                end: if anchored { 0 } else { req.end },
                quote: req.quote,
                messages: vec![req.message],
                drawing,
                page_drawing,
            }),
            _ => return Err("Comment thread has changed"),
        }
        if let Some(activity) = &self.activity_tx {
            activity.send_replace(Instant::now());
        }
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
        Ok(())
    }

    pub(crate) fn submitted_after_comment(&self) -> Option<UserResponse> {
        let state = self.state.lock().expect("session state lock poisoned");
        (state.wait_delivery == WaitDelivery::Comment)
            .then(|| state.responses.get(&state.turn_id).cloned())
            .flatten()
    }

    pub fn submit(&self, req: RespondRequest) -> Result<(), SubmitError> {
        self.submit_with_image(req, None, 0, false)
    }

    pub(crate) fn revise_answer(
        &self,
        session_id: &str,
        turn: u64,
        revision: u64,
        correction: Option<String>,
    ) -> Result<(), &'static str> {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if self.session_id() != session_id
            || state.turn_id != turn
            || state.answer_revision != revision
            || state.status != SessionStatus::Submitted
        {
            return Err("対象の回答は更新または終了されました。");
        }
        let delivered = state.wait_delivery == WaitDelivery::Submitted;
        if let Some(text) = correction {
            if !delivered || text.trim().is_empty() {
                return Err("引き渡し済みの回答への訂正文を入力してください。");
            }
            state
                .responses
                .get_mut(&turn)
                .expect("submitted response")
                .corrections
                .push(text);
            state.pending_correction = true;
        } else {
            if delivered {
                return Err("すでに引き渡し済みです。訂正を送信してください。");
            }
            state.withdrawn = state.responses.remove(&turn);
            state.answer_revision += 1;
            state.status = SessionStatus::AwaitingInput;
        }
        self.touch_activity(&mut state);
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
        Ok(())
    }

    pub(crate) fn submit_with_image(
        &self,
        mut req: RespondRequest,
        png: Option<&[u8]>,
        revision: u64,
        keep_image: bool,
    ) -> Result<(), SubmitError> {
        let mut state = self.state.lock().expect("session state lock poisoned");
        if state.status != SessionStatus::AwaitingInput || revision != state.answer_revision {
            return Err(SubmitError::NotAwaitingInput);
        }
        if req.turn_id != state.turn_id {
            return Err(SubmitError::TurnMismatch {
                expected: state.turn_id,
                actual: req.turn_id,
            });
        }
        let (drawings, page_drawing) =
            normalize_submission_drawings(req.drawings, req.page_drawing, state.screen.as_ref())
                .ok_or(SubmitError::InvalidDrawing)?;
        let (title, mut answers) = match state.screen.as_ref() {
            Some(screen) => {
                let ordered = screen
                    .questions
                    .iter()
                    .map(|q| {
                        Ok(AnsweredQuestion {
                            rating: q.rating.clone(),
                            id: q.id.clone(),
                            text: q.text.clone(),
                            answer: q
                                .checked_answer(req.answers.remove(&q.id))
                                .ok_or(SubmitError::InvalidAnswer)?,
                        })
                    })
                    .collect::<Result<Vec<_>, SubmitError>>()?;
                (screen.title.clone(), ordered)
            }
            None => (String::new(), Vec::new()),
        };
        for (id, answer) in req.answers {
            if !matches!(answer, crate::model::Answer::Text(_)) {
                return Err(SubmitError::InvalidAnswer);
            }
            answers.push(AnsweredQuestion {
                rating: None,
                id,
                text: String::new(),
                answer,
            });
        }
        let image_path = if let Some(png) = png {
            let store = self.store.as_ref().ok_or(SubmitError::ImageStorage)?;
            Some(
                store
                    .writer
                    .save_image(&store.record_id, req.turn_id, png)
                    .map_err(|_| SubmitError::ImageStorage)?,
            )
        } else if keep_image {
            state.withdrawn.as_ref().and_then(|r| r.image_path.clone())
        } else {
            None
        };
        state.withdrawn = None;
        state.status = SessionStatus::Submitted;
        state.responses.insert(
            req.turn_id,
            UserResponse {
                corrections: vec![],
                title,
                answers,
                note: req.note,
                image_path,
                drawings,
                page_drawing,
            },
        );
        self.touch_activity(&mut state);
        self.persist_locked(&state);
        self.tx.send_replace(state.snapshot());
        Ok(())
    }

    pub fn progress(
        &self,
        session_id: &str,
        turn_id: u64,
        message: &str,
    ) -> Result<(), &'static str> {
        if message.trim().is_empty()
            || message.contains(['\r', '\n'])
            || message.chars().count() > 120
        {
            return Err("Expected a nonblank single line of at most 120 characters");
        }
        let mut state = self.state.lock().expect("session state lock poisoned");
        if self.session_id() != session_id
            || state.turn_id != turn_id
            || state.status != SessionStatus::Submitted
            || state.wait_delivery != WaitDelivery::Submitted
        {
            return Err(
                "Progress requires the current session and turn after a submitted wait result",
            );
        }
        state.progress = Some(message.trim().to_owned());
        if let Some(activity) = &self.activity_tx {
            activity.send_replace(Instant::now());
        }
        self.tx.send_replace(state.snapshot());
        Ok(())
    }

    pub async fn wait_for_response(&self, turn_id: u64) -> Result<WaitResponse, WaitError> {
        let mut rx = self.tx.subscribe();
        loop {
            {
                let mut state = self.state.lock().expect("session state lock poisoned");
                if state.turn_id == turn_id
                    && state.status != SessionStatus::Closed
                    && let Some(thread) = state.threads.iter().find(|t| t.messages.len() % 2 == 1)
                {
                    let thread = thread.clone();
                    state.wait_delivery = WaitDelivery::Comment;
                    return Ok(WaitResponse::Comment {
                        session_id: self.session_id().into(),
                        turn_id,
                        revision: thread.messages.len(),
                        thread,
                    });
                }
                if state.closed_awaiting_turn == Some(turn_id) {
                    state.closed_awaiting_turn = None;
                    self.closed_collected_tx.send_replace(true);
                }
                if let Some(response) = state.responses.get(&turn_id) {
                    let submitted = WaitResponse::Submitted {
                        corrections: response.corrections.clone(),
                        turn_id,
                        title: response.title.clone(),
                        answers: response.answers.clone(),
                        note: response.note.clone(),
                        image_path: response.image_path.clone(),
                        drawings: response.drawings.clone(),
                        page_drawing: response.page_drawing.clone(),
                    };
                    if state.turn_id == turn_id {
                        state.pending_correction = false;
                    }
                    if state.turn_id == turn_id && state.wait_delivery != WaitDelivery::Submitted {
                        state.wait_delivery = WaitDelivery::Submitted;
                        if state.status == SessionStatus::Submitted {
                            self.tx.send_replace(state.snapshot());
                        }
                    }
                    return Ok(submitted);
                }
                if let Some((failed_turn, msg)) = &state.aborted_turn_error
                    && *failed_turn == turn_id
                {
                    return Err(WaitError::BrowserOpenFailed(msg.clone()));
                }
                if state.turn_id != turn_id {
                    return Err(WaitError::TurnMismatch {
                        expected: state.turn_id,
                        actual: turn_id,
                    });
                }
                if state.status == SessionStatus::Closed {
                    return Ok(WaitResponse::Closed {
                        turn_id,
                        reason: state.close_reason.unwrap_or(CloseReason::AiClosed),
                    });
                }
                if state.status != SessionStatus::AwaitingInput {
                    return Err(WaitError::NotAwaitingInput);
                }
                let _ = rx.borrow_and_update();
            }
            if rx.changed().await.is_err() {
                return Err(WaitError::NotAwaitingInput);
            }
        }
    }
}

impl Default for SessionManager {
    fn default() -> Self {
        Self::new()
    }
}

/// Caps on a drawing: generous for hand-drawn annotation, bounded so
/// one response cannot carry an unbounded payload. A rectangle or a
/// line spends 2 points (its defining pair) against the total.
const MAX_DRAWING_SHAPES: usize = 100;
const MAX_PEN_POINTS: usize = 2_000;
const MAX_DRAWING_POINTS: usize = 20_000;

/// Validates and normalizes figure drawings and an optional page drawing
/// for one submission: figure drawings and `page_drawing` are mutually
/// exclusive, and both share the combined `MAX_DRAWING_POINTS` budget.
fn normalize_submission_drawings(
    drawings: Vec<FigureDrawing>,
    page_drawing: Option<PageDrawing>,
    screen: Option<&ScreenPayload>,
) -> Option<(Vec<FigureDrawing>, Option<PageDrawing>)> {
    if !drawings.is_empty() && page_drawing.is_some() {
        return None;
    }
    let mut total_points = 0usize;
    let drawings = normalize_drawings_with_budget(drawings, screen, &mut total_points)?;
    let page_drawing = match page_drawing {
        Some(pd) => Some(normalize_page_drawing(pd, &mut total_points)?),
        None => None,
    };
    Some((drawings, page_drawing))
}

/// Validates drawings against the screen currently on display and
/// normalizes them for storage: every target must exist among the
/// body's figure elements, targets must not repeat, shapes and points
/// must be non-empty and within the caps, and every coordinate must
/// be a finite fraction inside the figure. Coordinates are quantized
/// to a 4-decimal grid so the stored drawing is short and stable.
/// Returns `None` on the first violation; the caller rejects the whole
/// submission rather than silently dropping invalid entries.
fn normalize_drawings_with_budget(
    drawings: Vec<FigureDrawing>,
    screen: Option<&ScreenPayload>,
    total_points: &mut usize,
) -> Option<Vec<FigureDrawing>> {
    if drawings.is_empty() {
        return Some(drawings);
    }
    let figures = figure_count(screen?);
    let mut seen = HashSet::with_capacity(drawings.len());
    let mut normalized = Vec::with_capacity(drawings.len());
    for drawing in drawings {
        if !seen.insert(drawing.target) {
            return None;
        }
        normalized.push(normalize_one_drawing(drawing, figures, total_points)?);
    }
    Some(normalized)
}

/// Validates and normalizes a page-level drawing using the same shape rules
/// and shared point budget as figure drawings, without a figure target check.
fn normalize_page_drawing(
    page_drawing: PageDrawing,
    total_points: &mut usize,
) -> Option<PageDrawing> {
    if !page_drawing.ref_width.is_finite()
        || !page_drawing.ref_height.is_finite()
        || page_drawing.ref_width < 0.0
        || page_drawing.ref_height < 0.0
    {
        return None;
    }
    let shapes = normalize_shapes(page_drawing.shapes, total_points)?;
    Some(PageDrawing {
        shapes,
        ref_width: page_drawing.ref_width,
        ref_height: page_drawing.ref_height,
    })
}

fn figure_count(screen: &ScreenPayload) -> usize {
    screen
        .body_html
        .iter()
        .chain(screen.sections.iter().map(|s| &s.html))
        .map(|html| count_figure_elements(html))
        .sum()
}

/// Validates the drawing a comment is anchored to, against the screen
/// currently on display — the same rules a submitted drawing follows,
/// so a thread's stored anchor and a submitted drawing of the same
/// shapes are identical values.
fn normalize_comment_drawing(
    drawing: FigureDrawing,
    screen: Option<&ScreenPayload>,
) -> Option<FigureDrawing> {
    let figures = figure_count(screen?);
    let mut total_points = 0usize;
    normalize_one_drawing(drawing, figures, &mut total_points)
}

fn normalize_one_drawing(
    drawing: FigureDrawing,
    figures: usize,
    total_points: &mut usize,
) -> Option<FigureDrawing> {
    if drawing.target >= figures {
        return None;
    }
    let shapes = normalize_shapes(drawing.shapes, total_points)?;
    Some(FigureDrawing {
        target: drawing.target,
        shapes,
    })
}

fn normalize_shapes(shapes: Vec<DrawShape>, total_points: &mut usize) -> Option<Vec<DrawShape>> {
    if shapes.is_empty() || shapes.len() > MAX_DRAWING_SHAPES {
        return None;
    }
    let mut normalized = Vec::with_capacity(shapes.len());
    for shape in shapes {
        *total_points = total_points.saturating_add(shape.point_count());
        if *total_points > MAX_DRAWING_POINTS {
            return None;
        }
        normalized.push(normalize_shape(shape)?);
    }
    Some(normalized)
}

fn normalize_shape(shape: DrawShape) -> Option<DrawShape> {
    let in_range = |v: f64| v.is_finite() && (0.0..=1.0).contains(&v);
    let round = |v: f64| {
        let r = (v * 10_000.0).round() / 10_000.0;
        if r == 0.0 { 0.0 } else { r }
    };
    let point = |p: (f64, f64)| -> Option<(f64, f64)> {
        if in_range(p.0) && in_range(p.1) {
            Some((round(p.0), round(p.1)))
        } else {
            None
        }
    };
    match shape {
        DrawShape::Pen { points } => {
            if points.is_empty() || points.len() > MAX_PEN_POINTS {
                return None;
            }
            let mut normalized = Vec::with_capacity(points.len());
            for p in points {
                normalized.push(point(p)?);
            }
            Some(DrawShape::Pen { points: normalized })
        }
        DrawShape::Rect { from, to } => {
            let from = point(from)?;
            let to = point(to)?;
            // Normalize the corner order so the stored rectangle reads
            // the same whichever way the user dragged. A rectangle with
            // zero width or height renders as nothing in SVG, so it
            // counts as degenerate too.
            let lo = (from.0.min(to.0), from.1.min(to.1));
            let hi = (from.0.max(to.0), from.1.max(to.1));
            if lo.0 == hi.0 || lo.1 == hi.1 {
                return None;
            }
            Some(DrawShape::Rect { from: lo, to: hi })
        }
        DrawShape::Line { from, to } => {
            let from = point(from)?;
            let to = point(to)?;
            if from == to {
                return None;
            }
            Some(DrawShape::Line { from, to })
        }
    }
}

/// Whether a tag's attribute text carries `class` with the given token.
/// Attribute names match case-insensitively; class tokens are
/// case-sensitive, like the browser's classList. A repeated `class`
/// attribute resolves to the first one, as in the browser.
fn tag_has_class_token(attrs: &str, token: &str) -> bool {
    let bytes = attrs.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let name = &attrs[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = "";
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let value_start = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                value = &attrs[value_start..i];
                i = (i + 1).min(bytes.len());
            } else {
                let value_start = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                value = &attrs[value_start..i];
            }
        }
        if name.eq_ignore_ascii_case("class") {
            return value.split_ascii_whitespace().any(|t| t == token);
        }
    }
    false
}

/// Counts the figure elements in the body — inline `svg` diagrams, `img`
/// elements, chart blocks (`<pre class="chart">`, which the page renders
/// into an SVG chart), and Mermaid diagram blocks (`<pre
/// class="mermaid">`, which the page renders into an SVG in place) — in
/// document order, matching the order the browser renders them in. Tags
/// are skipped as a whole (honoring quoted attribute values), HTML
/// comments are ignored, and `svg`/`img` tags inside `<span class="spark">`
/// are excluded to match the client's figure counting.
fn count_figure_elements(body_html: &str) -> usize {
    let bytes = body_html.as_bytes();
    let mut count = 0;
    let mut spark_span_depth = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        if body_html[i..].starts_with("<!--") {
            match body_html[i + 4..].find("-->") {
                Some(end) => i += 4 + end + 3,
                None => break,
            }
            continue;
        }
        let next = bytes.get(i + 1).copied().unwrap_or_default();
        if !(next.is_ascii_alphabetic() || matches!(next, b'/' | b'!' | b'?')) {
            i += 1;
            continue;
        }
        // Read the tag name (after an optional closing slash), then skip to
        // the closing `>` without being fooled by `>` inside quoted values.
        // `-` and `_` belong to the name, so a custom element such as
        // `<pre-foo>` or `<svg-icon>` is not mistaken for the tag it
        // merely starts with (the front counts elements by full tag name).
        let name_start = if next == b'/' { i + 2 } else { i + 1 };
        let mut j = name_start;
        while j < bytes.len()
            && (bytes[j].is_ascii_alphanumeric() || matches!(bytes[j], b'-' | b'_'))
        {
            j += 1;
        }
        let name = &bytes[name_start..j];
        let is_closing = next == b'/';
        if !is_closing
            && spark_span_depth == 0
            && (name.eq_ignore_ascii_case(b"svg") || name.eq_ignore_ascii_case(b"img"))
        {
            count += 1;
        }
        let is_pre = !is_closing && name.eq_ignore_ascii_case(b"pre");
        let is_span = name.eq_ignore_ascii_case(b"span");
        let attr_start = j;
        let mut quote = 0u8;
        let mut closed = false;
        while j < bytes.len() {
            let b = bytes[j];
            j += 1;
            if quote != 0 {
                if b == quote {
                    quote = 0;
                }
            } else if b == b'"' || b == b'\'' {
                quote = b;
            } else if b == b'>' {
                closed = true;
                break;
            }
        }
        if is_pre && closed {
            // An unterminated tag never becomes an element in the
            // browser, so only a closed tag can be a figure block.
            if tag_has_class_token(&body_html[attr_start..j - 1], "chart")
                || tag_class_has_mermaid(&bytes[attr_start..j - 1])
            {
                count += 1;
            }
        } else if is_span && closed {
            if is_closing {
                spark_span_depth = spark_span_depth.saturating_sub(1);
            } else if spark_span_depth > 0
                || tag_has_class_token(&body_html[attr_start..j - 1], "spark")
            {
                spark_span_depth += 1;
            }
        }
        i = j;
    }
    count
}

/// Whether a tag's first `class` attribute lists the exact token
/// `mermaid`: the same test the browser applies with
/// `classList.contains("mermaid")` (attribute names case-insensitive,
/// class tokens case-sensitive, and a repeated attribute is dropped in
/// favor of the first, as in HTML parsing). Values may be double-quoted,
/// single-quoted, or unquoted; a `class` appearing inside another
/// attribute's quoted value does not count.
fn tag_class_has_mermaid(attrs: &[u8]) -> bool {
    let mut i = 0;
    while i < attrs.len() {
        while i < attrs.len() && (attrs[i].is_ascii_whitespace() || attrs[i] == b'/') {
            i += 1;
        }
        if i >= attrs.len() {
            break;
        }
        let name_start = i;
        while i < attrs.len()
            && !attrs[i].is_ascii_whitespace()
            && attrs[i] != b'='
            && attrs[i] != b'/'
        {
            i += 1;
        }
        let name = &attrs[name_start..i];
        while i < attrs.len() && attrs[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value: &[u8] = &[];
        if i < attrs.len() && attrs[i] == b'=' {
            i += 1;
            while i < attrs.len() && attrs[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < attrs.len() && (attrs[i] == b'"' || attrs[i] == b'\'') {
                let quote = attrs[i];
                i += 1;
                let value_start = i;
                while i < attrs.len() && attrs[i] != quote {
                    i += 1;
                }
                value = &attrs[value_start..i];
                if i < attrs.len() {
                    i += 1;
                }
            } else {
                let value_start = i;
                while i < attrs.len() && !attrs[i].is_ascii_whitespace() {
                    i += 1;
                }
                value = &attrs[value_start..i];
            }
        }
        if name.eq_ignore_ascii_case(b"class") {
            return value
                .split(|b| b.is_ascii_whitespace())
                .any(|token| token == b"mermaid");
        }
    }
    false
}

#[cfg(test)]
mod tests;
