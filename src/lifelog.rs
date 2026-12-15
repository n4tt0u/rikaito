use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::Value;

#[derive(Clone)]
pub struct LifecycleLog {
    path: PathBuf,
    lock: Arc<Mutex<()>>,
}

impl LifecycleLog {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join("lifecycle.jsonl"),
            lock: Arc::new(Mutex::new(())),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn record(&self, event: &str, fields: Value) {
        let mut object = match fields {
            Value::Object(map) => map,
            other => {
                let mut map = serde_json::Map::new();
                map.insert("detail".to_string(), other);
                map
            }
        };
        object.insert("ts_ms".to_string(), Value::from(crate::store::now_ms()));
        object.insert("event".to_string(), Value::String(event.to_string()));
        let Ok(line) = serde_json::to_string(&Value::Object(object)) else {
            return;
        };

        let _guard = self
            .lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
        else {
            return;
        };
        let _ = file.write_all(line.as_bytes());
        let _ = file.write_all(b"\n");
        let _ = file.flush();
    }
}

pub fn install_panic_hook(log: LifecycleLog) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = if let Some(message) = info.payload().downcast_ref::<&str>() {
            (*message).to_string()
        } else if let Some(message) = info.payload().downcast_ref::<String>() {
            message.clone()
        } else {
            "unknown panic".to_string()
        };
        let location = info
            .location()
            .map(|loc| format!("{}:{}:{}", loc.file(), loc.line(), loc.column()))
            .unwrap_or_default();
        log.record(
            "panic",
            serde_json::json!({ "message": message, "location": location }),
        );
        previous(info);
    }));
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let pid = std::process::id();
            let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
            let path =
                std::env::temp_dir().join(format!("rikaito-lifelog-test-{label}-{pid}-{seq}"));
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

    fn read_lines(path: &Path) -> Vec<Value> {
        fs::read_to_string(path)
            .unwrap()
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    #[test]
    fn record_appends_parseable_json_lines_with_merged_fields() {
        let tmp = TempDir::new("record");
        let log = LifecycleLog::new(tmp.path());

        log.record("http_started", serde_json::json!({ "port": 1234 }));
        log.record("process_start", serde_json::json!({ "pid": 42 }));

        let lines = read_lines(log.path());
        assert_eq!(lines.len(), 2);
        assert!(lines[0]["ts_ms"].is_i64());
        assert_eq!(lines[0]["event"], "http_started");
        assert_eq!(lines[0]["port"], 1234);
        assert_eq!(lines[1]["event"], "process_start");
        assert_eq!(lines[1]["pid"], 42);
    }

    #[test]
    fn panic_hook_records_panic_message() {
        let tmp = TempDir::new("panic");
        let log = LifecycleLog::new(tmp.path());
        install_panic_hook(log.clone());

        let message = format!("rikaito-lifelog-panic-{}", std::process::id());
        let message_for_thread = message.clone();
        let thread = std::thread::spawn(move || panic!("{message_for_thread}"));
        let _ = thread.join();

        let lines = read_lines(log.path());
        let panic_line = lines
            .iter()
            .find(|line| line["event"] == "panic" && line["message"] == message)
            .expect("panic event should be recorded");
        assert_eq!(panic_line["message"], message);
    }
}
