use std::time::{Duration, Instant};

use tokio::sync::watch;

const DEFAULT_POLL_INTERVAL: Duration = Duration::from_millis(500);

/// Waits until `timeout` has elapsed since the latest activity timestamp in `activity_rx`.
/// Resets whenever `activity_rx` receives a newer timestamp.
pub async fn wait_for_idle_timeout(mut activity_rx: watch::Receiver<Instant>, timeout: Duration) {
    loop {
        let last = *activity_rx.borrow_and_update();
        let remaining = timeout.saturating_sub(last.elapsed());
        if remaining.is_zero() {
            return;
        }
        tokio::select! {
            _ = tokio::time::sleep(remaining) => {
                let current = *activity_rx.borrow_and_update();
                if current.elapsed() >= timeout {
                    return;
                }
            }
            res = activity_rx.changed() => {
                if res.is_err() {
                    std::future::pending::<()>().await;
                }
            }
        }
    }
}

/// Captures the parent process identity at startup (before MCP initialization) so that
/// parent termination is detected even if the parent dies during the handshake.
pub struct ParentWatcher {
    inner: platform::CapturedParent,
}

impl ParentWatcher {
    pub fn capture() -> Self {
        Self {
            inner: platform::capture_parent(),
        }
    }

    /// Waits until the captured parent process exits.
    /// Returns `true` when parent termination is positively detected, or `false` if cancelled
    /// or if parent monitoring is unavailable on the current platform/environment.
    pub async fn wait_for_exit(self, cancel_rx: watch::Receiver<bool>) -> bool {
        platform::wait_for_captured_parent(self.inner, DEFAULT_POLL_INTERVAL, cancel_rx).await
    }
}

#[cfg(test)]
pub(crate) async fn wait_for_pid_exit(
    pid: u32,
    poll_interval: Duration,
    cancel_rx: watch::Receiver<bool>,
) -> bool {
    platform::wait_for_pid_exit(pid, false, poll_interval, cancel_rx).await
}

#[cfg(windows)]
mod platform {
    use std::mem::size_of;
    use std::time::Duration;

    use tokio::sync::watch;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, FILETIME, GetLastError, HANDLE,
        INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetProcessTimes, OpenProcess,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };

    pub struct CapturedParent {
        parent_pid: Option<u32>,
    }

    pub fn capture_parent() -> CapturedParent {
        CapturedParent {
            parent_pid: find_parent_pid(),
        }
    }

    struct SendHandle(HANDLE);
    // SAFETY: Win32 process/snapshot handles are kernel object handles that can safely be
    // transferred across threads and closed with CloseHandle.
    unsafe impl Send for SendHandle {}

    impl SendHandle {
        fn raw(&self) -> HANDLE {
            self.0
        }
    }

    impl Drop for SendHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    fn find_parent_pid() -> Option<u32> {
        let current_pid = unsafe { GetCurrentProcessId() };
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            tracing::warn!("CreateToolhelp32Snapshot failed while finding parent PID");
            return None;
        }
        let _guard = SendHandle(snapshot);

        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        if unsafe { Process32FirstW(snapshot, &mut entry) } == 0 {
            return None;
        }
        loop {
            if entry.th32ProcessID == current_pid {
                return (entry.th32ParentProcessID != 0).then_some(entry.th32ParentProcessID);
            }
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                return None;
            }
        }
    }

    fn pid_exists_in_snapshot(target_pid: u32) -> Option<bool> {
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return None;
        }
        let _guard = SendHandle(snapshot);

        let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        if unsafe { Process32FirstW(snapshot, &mut entry) } == 0 {
            return None;
        }
        loop {
            if entry.th32ProcessID == target_pid {
                return Some(true);
            }
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                return Some(false);
            }
        }
    }

    fn process_creation_time(handle: HANDLE) -> Option<u64> {
        let mut create = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut exit = create;
        let mut kernel = create;
        let mut user = create;
        let ok = unsafe { GetProcessTimes(handle, &mut create, &mut exit, &mut kernel, &mut user) };
        if ok == 0 {
            return None;
        }
        Some(((create.dwHighDateTime as u64) << 32) | (create.dwLowDateTime as u64))
    }

    async fn poll_pid_in_snapshot(
        pid: u32,
        poll_interval: Duration,
        mut cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        loop {
            if *cancel_rx.borrow() {
                return false;
            }
            let exists = tokio::task::spawn_blocking(move || pid_exists_in_snapshot(pid))
                .await
                .ok()
                .flatten();
            if exists == Some(false) {
                return true;
            }
            tokio::select! {
                _ = tokio::time::sleep(poll_interval) => {}
                res = cancel_rx.changed() => {
                    if res.is_err() || *cancel_rx.borrow() {
                        return false;
                    }
                }
            }
        }
    }

    pub async fn wait_for_captured_parent(
        captured: CapturedParent,
        poll_interval: Duration,
        cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        let Some(parent_pid) = captured.parent_pid else {
            return false;
        };
        wait_for_pid_exit(parent_pid, true, poll_interval, cancel_rx).await
    }

    pub async fn wait_for_pid_exit(
        pid: u32,
        verify_older_than_self: bool,
        poll_interval: Duration,
        cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        let handle = unsafe {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            )
        };
        if !handle.is_null() {
            let owned = SendHandle(handle);
            if verify_older_than_self
                && let (Some(parent_created), Some(self_created)) = (
                    process_creation_time(owned.raw()),
                    process_creation_time(unsafe { GetCurrentProcess() }),
                )
                && parent_created > self_created
            {
                // Parent PID was already recycled by a newer process.
                return true;
            }

            let wait_slice_ms = poll_interval.as_millis().clamp(10, 500) as u32;
            return tokio::task::spawn_blocking(move || {
                loop {
                    if *cancel_rx.borrow() {
                        return false;
                    }
                    let res = unsafe { WaitForSingleObject(owned.raw(), wait_slice_ms) };
                    if res == WAIT_OBJECT_0 {
                        return true;
                    }
                    if res != WAIT_TIMEOUT {
                        tracing::warn!(pid, wait_result = res, "WaitForSingleObject failed");
                        return false;
                    }
                }
            })
            .await
            .unwrap_or(false);
        }

        let err = unsafe { GetLastError() };
        if err == ERROR_ACCESS_DENIED {
            tracing::debug!(
                pid,
                "OpenProcess access denied for parent process; falling back to snapshot polling"
            );
            return poll_pid_in_snapshot(pid, poll_interval, cancel_rx).await;
        }
        if err == ERROR_INVALID_PARAMETER {
            return pid_exists_in_snapshot(pid) == Some(false);
        }
        tracing::warn!(pid, error = err, "OpenProcess failed for parent process");
        false
    }
}

#[cfg(unix)]
mod platform {
    use std::time::Duration;

    use tokio::sync::watch;

    pub struct CapturedParent {
        initial_ppid: libc::pid_t,
    }

    pub fn capture_parent() -> CapturedParent {
        CapturedParent {
            initial_ppid: unsafe { libc::getppid() },
        }
    }

    pub async fn wait_for_captured_parent(
        captured: CapturedParent,
        poll_interval: Duration,
        mut cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        let initial_ppid = captured.initial_ppid;
        if initial_ppid <= 1 {
            tracing::debug!(
                initial_ppid,
                "parent PID is already init/1; skipping parent-exit watcher"
            );
            return false;
        }
        loop {
            if *cancel_rx.borrow() {
                return false;
            }
            if unsafe { libc::getppid() } != initial_ppid {
                return true;
            }
            if !pid_is_alive(initial_ppid) {
                return true;
            }
            tokio::select! {
                _ = tokio::time::sleep(poll_interval) => {}
                res = cancel_rx.changed() => {
                    if res.is_err() || *cancel_rx.borrow() {
                        return false;
                    }
                }
            }
        }
    }

    #[cfg(test)]
    pub async fn wait_for_pid_exit(
        pid: u32,
        _verify_older_than_self: bool,
        poll_interval: Duration,
        mut cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        let target = pid as libc::pid_t;
        loop {
            if *cancel_rx.borrow() {
                return false;
            }
            if !pid_is_alive(target) {
                return true;
            }
            tokio::select! {
                _ = tokio::time::sleep(poll_interval) => {}
                res = cancel_rx.changed() => {
                    if res.is_err() || *cancel_rx.borrow() {
                        return false;
                    }
                }
            }
        }
    }

    fn pid_is_alive(pid: libc::pid_t) -> bool {
        let res = unsafe { libc::kill(pid, 0) };
        if res == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    }
}

#[cfg(not(any(windows, unix)))]
mod platform {
    use std::time::Duration;
    use tokio::sync::watch;

    pub struct CapturedParent;

    pub fn capture_parent() -> CapturedParent {
        CapturedParent
    }

    pub async fn wait_for_captured_parent(
        _captured: CapturedParent,
        _poll_interval: Duration,
        _cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        false
    }

    #[cfg(test)]
    pub async fn wait_for_pid_exit(
        _pid: u32,
        _verify_older_than_self: bool,
        _poll_interval: Duration,
        _cancel_rx: watch::Receiver<bool>,
    ) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use std::process::Stdio;

    use super::*;

    #[tokio::test]
    async fn idle_timeout_fires_after_inactivity_and_resets_on_activity() {
        let (tx, rx) = watch::channel(Instant::now());
        let handle = tokio::spawn(wait_for_idle_timeout(rx, Duration::from_millis(120)));

        // Activity at 60ms resets the 120ms deadline
        tokio::time::sleep(Duration::from_millis(60)).await;
        tx.send_replace(Instant::now());

        // At 120ms total (60ms since last activity), it must NOT have fired yet
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(
            !handle.is_finished(),
            "idle timeout should reset after activity"
        );

        // Within another ~100ms (160ms since last activity), it should fire
        tokio::time::timeout(Duration::from_millis(300), handle)
            .await
            .expect("idle timeout should fire after inactivity period")
            .unwrap();
    }

    #[tokio::test]
    async fn pid_exit_watcher_detects_process_termination_and_honors_cancel() {
        // Spawn a short-lived dummy process that sleeps until killed
        #[cfg(windows)]
        let mut child = tokio::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("failed to spawn dummy process");

        #[cfg(unix)]
        let mut child = tokio::process::Command::new("sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("failed to spawn dummy process");

        let pid = child.id().expect("child should have PID");

        // Cancellation returns false while process is still alive
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let cancel_handle =
            tokio::spawn(wait_for_pid_exit(pid, Duration::from_millis(25), cancel_rx));
        tokio::time::sleep(Duration::from_millis(40)).await;
        let _ = cancel_tx.send(true);
        let exited = tokio::time::timeout(Duration::from_secs(2), cancel_handle)
            .await
            .expect("cancelled watcher should stop promptly")
            .unwrap();
        assert!(!exited);

        // Watching until actual termination returns true
        let (_keep_tx, watch_rx) = watch::channel(false);
        let watch_handle =
            tokio::spawn(wait_for_pid_exit(pid, Duration::from_millis(25), watch_rx));
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(!watch_handle.is_finished());

        child.kill().await.unwrap();
        let _ = child.wait().await;

        let exited = tokio::time::timeout(Duration::from_secs(2), watch_handle)
            .await
            .expect("pid watcher should detect child exit promptly")
            .unwrap();
        assert!(exited);
    }
}
