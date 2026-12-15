use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::model::{CloseReason, CommentThread, ScreenPayload, SessionStatus, UserResponse};

pub const META_VERSION: u32 = 1;
pub const MS_PER_DAY: u64 = 86_400_000;

static NEXT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionMeta {
    pub version: u32,
    pub record_id: String,
    pub session_id: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub status: SessionStatus,
    pub close_reason: Option<CloseReason>,
    pub turn_id: u64,
    pub title: Option<String>,
    pub turn_count: u64,
    pub last_close_reason: Option<CloseReason>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TurnRecord {
    pub turn_id: u64,
    pub screen: Option<ScreenPayload>,
    pub threads: Vec<CommentThread>,
    pub response: Option<UserResponse>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoadedRecord {
    pub meta: SessionMeta,
    pub turns: Vec<TurnRecord>,
}

struct WriteTurnPayload {
    meta: SessionMeta,
    turn: TurnRecord,
}

pub(crate) struct RecordOwner {
    file: Option<fs::File>,
    tx: mpsc::Sender<WriteOp>,
}
impl Drop for RecordOwner {
    fn drop(&mut self) {
        // Release only after all pending writes have completed.
        let _ = self.tx.send(WriteOp::Release(self.file.take().unwrap()));
    }
}

enum WriteOp {
    Release(fs::File),
    WriteTurn(Box<WriteTurnPayload>),
    Flush(mpsc::Sender<()>),
}

type PersistErrorHook = Arc<dyn Fn(String) + Send + Sync>;

#[derive(Clone)]
pub struct StoreWriter {
    root: PathBuf,
    tx: mpsc::Sender<WriteOp>,
    error_hook: Arc<Mutex<Option<PersistErrorHook>>>,
    error_reported: Arc<AtomicBool>,
}

impl StoreWriter {
    pub fn new(sessions_root: PathBuf) -> Self {
        let (tx, rx) = mpsc::channel();
        let error_hook = Arc::new(Mutex::new(None));
        let error_reported = Arc::new(AtomicBool::new(false));
        let hook_for_loop = Arc::clone(&error_hook);
        let reported_for_loop = Arc::clone(&error_reported);
        let root = sessions_root.clone();
        thread::spawn(move || writer_loop(sessions_root, rx, hook_for_loop, reported_for_loop));
        Self {
            root,
            tx,
            error_hook,
            error_reported,
        }
    }

    pub fn set_error_hook(&self, hook: Arc<dyn Fn(String) + Send + Sync>) {
        let mut slot = self
            .error_hook
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = Some(hook);
    }

    pub(crate) fn owner(&self, file: fs::File) -> RecordOwner {
        RecordOwner {
            file: Some(file),
            tx: self.tx.clone(),
        }
    }
    pub(crate) fn new_owner(&self, id: &str) -> Option<RecordOwner> {
        let result = (|| {
            ensure_dir_0700(&self.root)?;
            ensure_dir_0700(&self.root.join(id))?;
            lock_record(&self.root, id)
        })();
        match result {
            Ok(file) => Some(self.owner(file)),
            Err(err) => {
                tracing::warn!(%err,"cannot lock new record; persistence disabled for this session");
                report_persist_error(&self.error_hook, &self.error_reported, err.to_string());
                None
            }
        }
    }
    pub fn write_turn(&self, meta: &SessionMeta, turn: &TurnRecord) {
        let payload = Box::new(WriteTurnPayload {
            meta: meta.clone(),
            turn: turn.clone(),
        });
        if let Err(err) = self.tx.send(WriteOp::WriteTurn(payload)) {
            tracing::warn!(error = %err, "failed to enqueue session turn write");
            report_persist_error(&self.error_hook, &self.error_reported, err.to_string());
        }
    }

    pub(crate) fn save_image(
        &self,
        record_id: &str,
        turn: u64,
        png: &[u8],
    ) -> std::io::Result<PathBuf> {
        let path = std::path::absolute(self.root.join(reply_image_path(record_id, turn)))?;
        write_atomic(&path, png)?;
        Ok(path)
    }

    pub fn flush(&self) {
        let (ack_tx, ack_rx) = mpsc::channel();
        if self.tx.send(WriteOp::Flush(ack_tx)).is_err() {
            return;
        }
        let _ = ack_rx.recv();
    }
}

fn report_persist_error(
    error_hook: &Mutex<Option<PersistErrorHook>>,
    error_reported: &AtomicBool,
    detail: String,
) {
    if error_reported.swap(true, Ordering::SeqCst) {
        return;
    }
    let hook = error_hook
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    if let Some(hook) = hook {
        hook(detail);
    }
}

fn writer_loop(
    sessions_root: PathBuf,
    rx: mpsc::Receiver<WriteOp>,
    error_hook: Arc<Mutex<Option<PersistErrorHook>>>,
    error_reported: Arc<AtomicBool>,
) {
    while let Ok(op) = rx.recv() {
        match op {
            WriteOp::Release(file) => drop(file),
            WriteOp::WriteTurn(payload) => {
                let WriteTurnPayload { meta, turn } = *payload;
                if let Err(err) = write_turn_files(&sessions_root, &meta, &turn) {
                    tracing::warn!(
                        record_id = %meta.record_id,
                        turn_id = turn.turn_id,
                        error = %err,
                        "failed to persist session turn"
                    );
                    report_persist_error(
                        error_hook.as_ref(),
                        error_reported.as_ref(),
                        err.to_string(),
                    );
                }
            }
            WriteOp::Flush(ack) => {
                let _ = ack.send(());
            }
        }
    }
}

fn write_turn_files(
    sessions_root: &Path,
    meta: &SessionMeta,
    turn: &TurnRecord,
) -> std::io::Result<()> {
    if !is_valid_record_id(&meta.record_id) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("invalid record_id: {:?}", meta.record_id),
        ));
    }

    ensure_dir_0700(sessions_root)?;
    let rdir = record_dir(sessions_root, &meta.record_id);
    ensure_dir_0700(&rdir)?;
    let tdir = turns_dir(&rdir);
    ensure_dir_0700(&tdir)?;

    let turn_bytes = serde_json::to_vec(turn).map_err(std::io::Error::other)?;
    write_atomic(&turn_path(&tdir, turn.turn_id), &turn_bytes)?;

    let meta_bytes = serde_json::to_vec(meta).map_err(std::io::Error::other)?;
    write_atomic(&meta_path(&rdir), &meta_bytes)?;

    Ok(())
}

fn ensure_dir_0700(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    set_permissions(dir, 0o700)
}

pub(crate) fn write_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = tmp_path_for(target);
    let write_result = (|| {
        let mut file = create_tmp_file(&tmp)?;
        set_permissions(&tmp, 0o600)?;
        file.write_all(bytes)?;
        file.flush()?;
        drop(file);
        fs::rename(&tmp, target)?;
        set_permissions(target, 0o600)?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    write_result
}

fn tmp_path_for(target: &Path) -> PathBuf {
    let pid = std::process::id();
    let seq = NEXT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_name = format!(".{name}.tmp.{pid}.{seq}");
    match target.parent() {
        Some(parent) => parent.join(tmp_name),
        None => PathBuf::from(tmp_name),
    }
}

#[cfg(unix)]
fn create_tmp_file(path: &Path) -> std::io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

#[cfg(not(unix))]
fn create_tmp_file(path: &Path) -> std::io::Result<fs::File> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
}

#[cfg(unix)]
fn set_permissions(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_permissions(_path: &Path, _mode: u32) -> std::io::Result<()> {
    Ok(())
}

pub fn is_valid_record_id(record_id: &str) -> bool {
    !record_id.is_empty()
        && record_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn record_dir(sessions_root: &Path, record_id: &str) -> PathBuf {
    sessions_root.join(record_id)
}

pub(crate) fn lock_record(root: &Path, id: &str) -> std::io::Result<fs::File> {
    if !is_valid_record_id(id) {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(record_dir(root, id).join("owner.lock"))?;
    file.try_lock()?;
    Ok(file)
}

pub(crate) fn resumable(root: &Path, id: &str) -> bool {
    if !is_valid_record_id(id) {
        return false;
    }
    match fs::File::options()
        .read(true)
        .write(true)
        .open(record_dir(root, id).join("owner.lock"))
    {
        Ok(file) if file.try_lock_shared().is_err() => return false,
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => return false,
        _ => {}
    }
    load_record(root, id).is_some_and(|r| r.meta.record_id == id)
}

fn meta_path(record_dir: &Path) -> PathBuf {
    record_dir.join("meta.json")
}

fn turns_dir(record_dir: &Path) -> PathBuf {
    record_dir.join("turns")
}

fn turn_path(turns_dir: &Path, turn_id: u64) -> PathBuf {
    turns_dir.join(format!("{turn_id:06}.json"))
}

fn reply_image_path(record_id: &str, turn: u64) -> PathBuf {
    Path::new(record_id).join(format!("reply-{turn}.png"))
}

pub(crate) fn load_reply_image(
    root: &Path,
    id: &str,
    turn_id: u64,
    ttl_days: u64,
) -> Option<Vec<u8>> {
    if !is_valid_record_id(id) {
        return None;
    }
    let dir = record_dir(root, id);
    if !dir.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let meta: SessionMeta = serde_json::from_slice(&fs::read(meta_path(&dir)).ok()?).ok()?;
    if meta.record_id != id || is_expired(&meta, ttl_days, now_ms()) || turn_id > meta.turn_id {
        return None;
    }
    // Read only the requested turn, even when the history contains many images.
    let bytes = fs::read(turn_path(&turns_dir(&dir), turn_id)).ok()?;
    let turn: TurnRecord = serde_json::from_slice(&bytes).ok()?;
    // The data directory may have a different spelling in serve-history.
    // Match the record and filename, but never open a path supplied by JSON.
    let relative = reply_image_path(id, turn_id);
    if turn.turn_id != turn_id || !turn.response?.image_path?.ends_with(&relative) {
        return None;
    }
    let path = root.join(relative);
    if !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    fs::read(path).ok()
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

pub fn load_record(sessions_root: &Path, record_id: &str) -> Option<LoadedRecord> {
    if !is_valid_record_id(record_id) {
        return None;
    }

    let rdir = record_dir(sessions_root, record_id);
    let mpath = meta_path(&rdir);
    let meta_bytes = match fs::read(&mpath) {
        Ok(bytes) => bytes,
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    path = %mpath.display(),
                    error = %err,
                    "failed to read session meta"
                );
            }
            return None;
        }
    };

    let meta: SessionMeta = match serde_json::from_slice(&meta_bytes) {
        Ok(meta) => meta,
        Err(err) => {
            tracing::warn!(
                path = %mpath.display(),
                error = %err,
                "failed to parse session meta"
            );
            return None;
        }
    };

    let tdir = turns_dir(&rdir);
    let entries = match fs::read_dir(&tdir) {
        Ok(entries) => entries,
        Err(err) => {
            tracing::warn!(
                path = %tdir.display(),
                error = %err,
                "failed to read session turns directory"
            );
            return None;
        }
    };

    let mut turns = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "failed to read session turn file"
                );
                continue;
            }
        };
        match serde_json::from_slice::<TurnRecord>(&bytes) {
            // A later turn file can survive an interrupted meta.json commit.
            Ok(turn) if turn.turn_id <= meta.turn_id => turns.push(turn),
            Ok(_) => continue,
            Err(err) => {
                tracing::warn!(
                    path = %path.display(),
                    error = %err,
                    "failed to parse session turn file; skipping"
                );
            }
        }
    }

    turns.sort_by_key(|turn| turn.turn_id);
    if !turns.iter().any(|turn| turn.turn_id == meta.turn_id) {
        tracing::warn!(
            record_id = %meta.record_id,
            turn_id = meta.turn_id,
            "current turn file missing or corrupt; ignoring record"
        );
        return None;
    }

    Some(LoadedRecord { meta, turns })
}

fn list_meta_entries(sessions_root: &Path) -> Vec<(String, SessionMeta)> {
    let Ok(entries) = fs::read_dir(sessions_root) else {
        return Vec::new();
    };
    let mut metas = Vec::new();
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(record_id) = file_name.to_str() else {
            continue;
        };
        if !is_valid_record_id(record_id) {
            continue;
        }
        let rdir = record_dir(sessions_root, record_id);
        if !rdir.is_dir() {
            continue;
        }
        let mpath = meta_path(&rdir);
        let Ok(bytes) = fs::read(&mpath) else {
            continue;
        };
        match serde_json::from_slice::<SessionMeta>(&bytes) {
            Ok(meta) => metas.push((record_id.to_string(), meta)),
            Err(err) => {
                tracing::warn!(
                    path = %mpath.display(),
                    error = %err,
                    "failed to parse session meta; skipping"
                );
            }
        }
    }
    metas
}

pub fn list_metas(sessions_root: &Path) -> Vec<SessionMeta> {
    list_meta_entries(sessions_root)
        .into_iter()
        .map(|(_, meta)| meta)
        .collect()
}

pub fn is_expired(meta: &SessionMeta, ttl_days: u64, now_ms: i64) -> bool {
    let age_ms = now_ms.saturating_sub(meta.updated_at);
    if age_ms <= 0 {
        return false;
    }
    let ttl_ms = ttl_days.saturating_mul(MS_PER_DAY);
    u64::try_from(age_ms)
        .map(|age| age > ttl_ms)
        .unwrap_or(false)
}

pub fn list_active_metas(sessions_root: &Path, ttl_days: u64, now_ms: i64) -> Vec<SessionMeta> {
    let mut metas: Vec<SessionMeta> = list_metas(sessions_root)
        .into_iter()
        .filter(|meta| !is_expired(meta, ttl_days, now_ms))
        .collect();
    metas.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| b.record_id.cmp(&a.record_id))
    });
    metas
}

pub(crate) fn is_favorite(root: &Path, id: &str) -> bool {
    is_valid_record_id(id) && record_dir(root, id).join("favorite").is_file()
}

pub(crate) fn set_favorite(
    root: &Path,
    id: &str,
    ttl_days: u64,
    favorite: bool,
) -> std::io::Result<bool> {
    if !is_valid_record_id(id) {
        return Ok(false);
    }
    let dir = record_dir(root, id);
    let bytes = match fs::read(meta_path(&dir)) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    let Ok(meta) = serde_json::from_slice::<SessionMeta>(&bytes) else {
        return Ok(false);
    };
    if meta.record_id != id || is_expired(&meta, ttl_days, now_ms()) {
        return Ok(false);
    }
    let marker = dir.join("favorite");
    if favorite {
        write_atomic(&marker, b"")?;
    } else if let Err(err) = fs::remove_file(marker)
        && err.kind() != std::io::ErrorKind::NotFound
    {
        return Err(err);
    }
    Ok(true)
}

pub fn load_unexpired_record(
    sessions_root: &Path,
    record_id: &str,
    ttl_days: u64,
    now_ms: i64,
) -> Option<LoadedRecord> {
    if !is_valid_record_id(record_id) {
        return None;
    }
    let (dir_name, meta) = list_meta_entries(sessions_root)
        .into_iter()
        .find(|(dir_name, meta)| dir_name == record_id && meta.record_id == record_id)?;
    if is_expired(&meta, ttl_days, now_ms) {
        return None;
    }
    let loaded = load_record(sessions_root, &dir_name)?;
    if is_expired(&loaded.meta, ttl_days, now_ms) {
        return None;
    }
    Some(loaded)
}

pub fn latest_meta(sessions_root: &Path, ttl_days: u64, now_ms: i64) -> Option<SessionMeta> {
    list_active_metas(sessions_root, ttl_days, now_ms)
        .into_iter()
        .next()
}

pub fn sweep_expired(
    sessions_root: &Path,
    ttl_days: u64,
    now_ms: i64,
    exclude_record_id: Option<&str>,
) -> usize {
    let mut removed = 0;
    for (dir_name, meta) in list_meta_entries(sessions_root) {
        if exclude_record_id == Some(dir_name.as_str())
            || exclude_record_id == Some(meta.record_id.as_str())
        {
            continue;
        }
        if !is_expired(&meta, ttl_days, now_ms) {
            continue;
        }
        let rdir = record_dir(sessions_root, &dir_name);
        let Ok(_owner) = lock_record(sessions_root, &dir_name) else {
            continue;
        };
        // The record may have been refreshed since the directory scan.
        let Ok(bytes) = fs::read(meta_path(&rdir)) else {
            continue;
        };
        if !serde_json::from_slice::<SessionMeta>(&bytes)
            .is_ok_and(|current| is_expired(&current, ttl_days, now_ms))
        {
            continue;
        }
        match fs::remove_dir_all(&rdir) {
            Ok(()) => removed += 1,
            Err(err) => {
                tracing::warn!(
                    path = %rdir.display(),
                    error = %err,
                    "failed to remove expired session record"
                );
            }
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AnsweredQuestion, DrawShape, FigureDrawing, Question};

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let pid = std::process::id();
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("rikaito-store-test-{label}-{pid}-{seq}"));
            fs::create_dir_all(&path).expect("failed to create temp test directory");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_meta(record_id: &str, updated_at: i64, turn_id: u64) -> SessionMeta {
        SessionMeta {
            version: META_VERSION,
            record_id: record_id.to_string(),
            session_id: format!("{record_id}-incarnation-1"),
            created_at: 1_000,
            updated_at,
            status: SessionStatus::AwaitingInput,
            close_reason: None,
            turn_id,
            title: Some(format!("Turn {turn_id}")),
            turn_count: turn_id,
            last_close_reason: None,
        }
    }

    fn sample_turn(turn_id: u64, title: &str, with_response: bool) -> TurnRecord {
        let drawing = FigureDrawing {
            target: 0,
            shapes: vec![DrawShape::Line {
                from: (0.1, 0.2),
                to: (0.8, 0.9),
            }],
        };
        TurnRecord {
            turn_id,
            screen: Some(ScreenPayload {
                title: title.to_string(),
                sections: vec![],
                body_html: Some("<p>Body</p>".to_string()),
                questions: vec![Question {
                    id: "q1".to_string(),
                    text: "Pick one".to_string(),
                    multiple: false,
                    ranking: false,
                    matrix: None,
                    rating: None,
                    number: None,
                    options: Some(vec!["A".to_string(), "B".to_string()]),
                }],
            }),
            threads: vec![CommentThread {
                page_drawing: None,
                start: 0,
                end: 4,
                quote: "Body".to_string(),
                messages: vec!["Question".to_string(), "Answer".to_string()],
                drawing: None,
            }],
            response: if with_response {
                Some(UserResponse {
                    corrections: vec![],
                    page_drawing: None,
                    title: title.to_string(),
                    answers: vec![AnsweredQuestion {
                        rating: None,
                        id: "q1".to_string(),
                        text: "Pick one".to_string(),
                        answer: "A".into(),
                    }],
                    note: "looks good".to_string(),
                    image_path: None,
                    drawings: vec![drawing],
                })
            } else {
                None
            },
        }
    }

    #[test]
    fn write_turn_flush_and_load_record_roundtrip() {
        let tmp = TempDir::new("roundtrip");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root.clone());

        let turn1 = sample_turn(1, "First", true);
        let mut meta1 = sample_meta("rec-1", 10_000, 1);
        meta1.status = SessionStatus::Submitted;
        meta1.title = Some("First".to_string());
        writer.write_turn(&meta1, &turn1);

        let turn2 = sample_turn(2, "Second", false);
        let meta2 = sample_meta("rec-1", 20_000, 2);
        writer.write_turn(&meta2, &turn2);
        writer.flush();

        let loaded = load_record(&sessions_root, "rec-1").expect("record should load");
        assert_eq!(loaded.meta, meta2);
        assert_eq!(loaded.turns, vec![turn1, turn2]);
    }

    #[test]
    fn persist_error_hook_fires_once_for_repeated_failures() {
        use std::sync::atomic::AtomicUsize;

        let tmp = TempDir::new("persist-error");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root);

        let count = Arc::new(AtomicUsize::new(0));
        let count_clone = Arc::clone(&count);
        writer.set_error_hook(Arc::new(move |_detail: String| {
            count_clone.fetch_add(1, Ordering::SeqCst);
        }));

        let bad_meta = sample_meta("../bad", 1_000, 1);
        writer.write_turn(&bad_meta, &sample_turn(1, "Bad", false));
        writer.flush();
        assert_eq!(count.load(Ordering::SeqCst), 1);

        writer.write_turn(&bad_meta, &sample_turn(2, "Bad again", false));
        writer.flush();
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }

    #[test]
    #[cfg(windows)]
    fn readonly_owner_prevents_resume() {
        let tmp = TempDir::new("readonly");
        let writer = StoreWriter::new(tmp.path().to_owned());
        writer.write_turn(&sample_meta("rec", 1, 1), &sample_turn(1, "test", false));
        writer.flush();
        let file = lock_record(tmp.path(), "rec").unwrap();
        let original = file.metadata().unwrap().permissions();
        let mut readonly = original.clone();
        readonly.set_readonly(true);
        file.set_permissions(readonly).unwrap();
        drop(file);
        let available = resumable(tmp.path(), "rec");
        fs::set_permissions(tmp.path().join("rec/owner.lock"), original).unwrap();
        assert!(!available);
    }

    #[test]
    fn latest_meta_selects_newest_within_ttl_and_breaks_ties_by_record_id_desc() {
        let tmp = TempDir::new("latest");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root.clone());

        let ttl_days = 30;
        let now = 40 * MS_PER_DAY as i64;
        let expired_time = now - (ttl_days as i64 * MS_PER_DAY as i64) - 1;

        let expired_meta = sample_meta("rec-expired", expired_time, 1);
        writer.write_turn(&expired_meta, &sample_turn(1, "Expired", false));

        let older_meta = sample_meta("rec-older", now - 5_000, 1);
        writer.write_turn(&older_meta, &sample_turn(1, "Older", false));

        let tie_a = sample_meta("rec-a", now - 1_000, 1);
        writer.write_turn(&tie_a, &sample_turn(1, "Tie A", false));

        let tie_b = sample_meta("rec-b", now - 1_000, 1);
        writer.write_turn(&tie_b, &sample_turn(1, "Tie B", false));
        writer.flush();

        let latest = latest_meta(&sessions_root, ttl_days, now).expect("should find latest");
        assert_eq!(latest.record_id, "rec-b");

        let active_ids: Vec<String> = list_active_metas(&sessions_root, ttl_days, now)
            .into_iter()
            .map(|m| m.record_id)
            .collect();
        assert_eq!(active_ids, vec!["rec-b", "rec-a", "rec-older"]);

        assert!(load_unexpired_record(&sessions_root, "rec-b", ttl_days, now).is_some());
        assert!(load_unexpired_record(&sessions_root, "rec-expired", ttl_days, now).is_none());
        assert!(load_unexpired_record(&sessions_root, "../evil", ttl_days, now).is_none());
        assert!(load_unexpired_record(&sessions_root, "missing", ttl_days, now).is_none());

        let only_expired_now = now + 40 * MS_PER_DAY as i64;
        assert_eq!(
            latest_meta(&sessions_root, ttl_days, only_expired_now),
            None
        );
        assert!(list_active_metas(&sessions_root, ttl_days, only_expired_now).is_empty());
    }

    #[test]
    fn is_expired_and_sweep_expired_respect_ttl_and_exclude() {
        let tmp = TempDir::new("sweep");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root.clone());

        let ttl_days = 30;
        let now = 100 * MS_PER_DAY as i64;
        let boundary_updated_at = now - (ttl_days as i64 * MS_PER_DAY as i64);

        let boundary = sample_meta("rec-boundary", boundary_updated_at, 1);
        assert!(!is_expired(&boundary, ttl_days, now));

        let just_expired = sample_meta("rec-expired-1", boundary_updated_at - 1, 1);
        assert!(is_expired(&just_expired, ttl_days, now));

        let excluded_expired = sample_meta("rec-excluded", boundary_updated_at - 10_000, 1);
        assert!(is_expired(&excluded_expired, ttl_days, now));

        let future_meta = sample_meta("rec-future", now + 5_000, 1);
        assert!(!is_expired(&future_meta, ttl_days, now));
        assert!(!is_expired(&just_expired, u64::MAX, now));

        writer.write_turn(&boundary, &sample_turn(1, "Boundary", false));
        writer.write_turn(&just_expired, &sample_turn(1, "Expired", false));
        writer.write_turn(&excluded_expired, &sample_turn(1, "Excluded", false));
        writer.write_turn(&future_meta, &sample_turn(1, "Future", false));
        writer.flush();

        let owner = lock_record(&sessions_root, &just_expired.record_id).unwrap();
        assert_eq!(
            sweep_expired(&sessions_root, ttl_days, now, Some("rec-excluded")),
            0
        );
        drop(owner);
        let removed = sweep_expired(&sessions_root, ttl_days, now, Some("rec-excluded"));
        assert_eq!(removed, 1);

        let mut remaining_ids: Vec<String> = list_metas(&sessions_root)
            .into_iter()
            .map(|m| m.record_id)
            .collect();
        remaining_ids.sort();
        assert_eq!(
            remaining_ids,
            vec![
                "rec-boundary".to_string(),
                "rec-excluded".to_string(),
                "rec-future".to_string(),
            ]
        );
    }

    #[test]
    fn load_record_returns_none_when_current_turn_missing_or_corrupt() {
        let tmp = TempDir::new("missing-turn");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root.clone());

        let turn1 = sample_turn(1, "One", true);
        let turn2 = sample_turn(2, "Two", false);
        let meta = sample_meta("rec-missing", 5_000, 2);
        writer.write_turn(&meta, &turn1);
        writer.write_turn(&meta, &turn2);
        writer.flush();

        let turn2_path = sessions_root
            .join("rec-missing")
            .join("turns")
            .join("000002.json");
        fs::remove_file(&turn2_path).expect("should remove current turn file");
        assert_eq!(load_record(&sessions_root, "rec-missing"), None);

        fs::write(&turn2_path, b"{broken json").expect("should write corrupt turn file");
        assert_eq!(load_record(&sessions_root, "rec-missing"), None);

        // If meta points at turn 1 while turn 2 is corrupt, turn 2 is skipped.
        let mut meta_turn1 = meta;
        meta_turn1.turn_id = 1;
        let mpath = sessions_root.join("rec-missing").join("meta.json");
        fs::write(&mpath, serde_json::to_vec(&meta_turn1).unwrap()).unwrap();

        let loaded = load_record(&sessions_root, "rec-missing").expect("turn 1 is intact");
        assert_eq!(loaded.meta, meta_turn1);
        assert_eq!(loaded.turns, vec![turn1]);
    }

    #[cfg(unix)]
    #[test]
    fn sets_restrictive_permissions_on_unix() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = TempDir::new("perms");
        let sessions_root = tmp.path().join("sessions");
        let writer = StoreWriter::new(sessions_root.clone());

        let meta = sample_meta("rec-perm", 1_000, 1);
        writer.write_turn(&meta, &sample_turn(1, "Perm", false));
        writer.flush();

        let root_mode = fs::metadata(&sessions_root).unwrap().permissions().mode() & 0o777;
        assert_eq!(root_mode, 0o700);

        let rdir = sessions_root.join("rec-perm");
        let rdir_mode = fs::metadata(&rdir).unwrap().permissions().mode() & 0o777;
        assert_eq!(rdir_mode, 0o700);

        let meta_mode = fs::metadata(rdir.join("meta.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(meta_mode, 0o600);

        let turn_mode = fs::metadata(rdir.join("turns").join("000001.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(turn_mode, 0o600);
    }
}
