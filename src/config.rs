use std::path::PathBuf;
use std::time::Duration;

pub const DEFAULT_SESSION_TTL_DAYS: u64 = 30;

pub const USAGE: &str = "Usage: rikaito [--port <PORT>] [--idle-timeout <SECS>] [--no-open] [--allow-host <HOST>] [--data-dir <PATH>] [--session-ttl-days <DAYS>] | rikaito serve-history [--port <PORT>] [--data-dir <PATH>] [--allow-host <HOST>] [--session-ttl-days <DAYS>] | rikaito wait <wait_url>";

const HELP: &str = "\
Usage:
  rikaito [OPTIONS]
  rikaito wait <WAIT_URL>
  rikaito serve-history [OPTIONS]

With no arguments, rikaito runs MCP over stdio and waits for a client.
The first presentation opens a browser by default.
  wait            Wait for a turn result using the wait URL returned by MCP.
  serve-history   Browse saved conversations in read-only mode.

MCP options:
  --port <PORT>               Preferred local HTTP port (0 for any available port).
  --idle-timeout <SECS>       Stop the MCP server after this much idle time.
  --no-open                   Do not open a browser automatically.
  --allow-host <HOST>         Allow an additional HTTP host (repeatable).
  --data-dir <PATH>           Use this data directory, or off to disable persistence.
  --session-ttl-days <DAYS>   Set the history retention window.
  -h, --help                  Show help.
  -V, --version               Show the version of this binary.

For command-specific help, run rikaito wait --help or rikaito serve-history --help.";

const WAIT_HELP: &str = "\
Usage: rikaito wait <WAIT_URL>

Wait for a turn result using the wait URL returned by MCP.
Run the executable and arguments returned by rikaito_present (wait_executable and wait_args).
  -h, --help   Show help for wait.";

const HISTORY_HELP: &str = "\
Usage: rikaito serve-history [OPTIONS]

Start a local, read-only history server and print the URL to open in a browser.
Use the same data directory as the MCP server.

Options:
  --port <PORT>               Preferred local HTTP port (0 for any available port).
  --allow-host <HOST>         Allow an additional HTTP host (repeatable).
  --data-dir <PATH>           Use this data directory (persistence must be enabled).
  --session-ttl-days <DAYS>   Set the history retention window.
  -h, --help                  Show help for serve-history.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerConfig {
    pub port: u16,
    pub idle_timeout: Option<Duration>,
    pub no_open: bool,
    pub allowed_hosts: Vec<String>,
    pub data_dir: Option<PathBuf>,
    pub session_ttl_days: u64,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            port: 0,
            idle_timeout: None,
            no_open: false,
            allowed_hosts: Vec::new(),
            data_dir: None,
            session_ttl_days: DEFAULT_SESSION_TTL_DAYS,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryConfig {
    pub port: u16,
    pub data_dir: PathBuf,
    pub allowed_hosts: Vec<String>,
    pub session_ttl_days: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CommandMode {
    Print(&'static str),
    Serve(ServerConfig),
    ServeHistory(HistoryConfig),
    Wait { url: String },
}

pub fn parse_args<F>(args: &[String], get_env: F) -> Result<CommandMode, String>
where
    F: Fn(&str) -> Option<String>,
{
    let info = match args {
        [flag] => match flag.as_str() {
            "-h" | "--help" => Some(HELP),
            "-V" | "--version" => Some(concat!("rikaito ", env!("CARGO_PKG_VERSION"))),
            _ => None,
        },
        [command, flag] if matches!(flag.as_str(), "-h" | "--help") => match command.as_str() {
            "wait" => Some(WAIT_HELP),
            "serve-history" => Some(HISTORY_HELP),
            _ => None,
        },
        _ => None,
    };
    if let Some(text) = info {
        return Ok(CommandMode::Print(text));
    }

    if args.first().map(String::as_str) == Some("wait") {
        return match args {
            [_, url] => Ok(CommandMode::Wait { url: url.clone() }),
            _ => Err(USAGE.to_string()),
        };
    }

    let history_only = args.first().map(String::as_str) == Some("serve-history");
    let args = if history_only { &args[1..] } else { args };

    let mut cli_port: Option<u16> = None;
    let mut cli_idle_timeout: Option<Duration> = None;
    let mut cli_no_open: Option<bool> = None;
    let mut cli_allowed_hosts: Vec<String> = Vec::new();
    let mut cli_data_dir: Option<Option<PathBuf>> = None;
    let mut cli_session_ttl_days: Option<u64> = None;

    let mut idx = 0;
    while idx < args.len() {
        let arg = &args[idx];
        if let Some(val) = take_flag_value(args, &mut idx, arg, "--port")? {
            cli_port = Some(parse_port("--port", val)?);
        } else if !history_only
            && let Some(val) = take_flag_value(args, &mut idx, arg, "--idle-timeout")?
        {
            cli_idle_timeout = Some(parse_idle_timeout("--idle-timeout", val)?);
        } else if !history_only && arg == "--no-open" {
            cli_no_open = Some(true);
        } else if let Some(val) = take_flag_value(args, &mut idx, arg, "--allow-host")? {
            cli_allowed_hosts.push(val.trim().to_string());
        } else if let Some(val) = take_flag_value(args, &mut idx, arg, "--data-dir")? {
            cli_data_dir = Some(parse_data_dir("--data-dir", val)?);
        } else if let Some(val) = take_flag_value(args, &mut idx, arg, "--session-ttl-days")? {
            cli_session_ttl_days = Some(parse_session_ttl_days("--session-ttl-days", val)?);
        } else {
            return Err(format!("unknown argument: {arg}\n{USAGE}"));
        }
        idx += 1;
    }

    let port = resolve_port(cli_port, &get_env)?;

    if history_only {
        // Keep history-only validation in its original order. Live-only environment
        // variables do not participate, and history always requires persistence.
        let allowed_hosts = resolve_allowed_hosts(cli_allowed_hosts, &get_env)?;
        let session_ttl_days = resolve_session_ttl_days(cli_session_ttl_days, &get_env)?;
        let data_dir = resolve_data_dir(cli_data_dir, &get_env)?.ok_or_else(|| {
            format!("serve-history requires a data directory, but persistence is off\n{USAGE}")
        })?;
        return Ok(CommandMode::ServeHistory(HistoryConfig {
            port,
            data_dir,
            allowed_hosts,
            session_ttl_days,
        }));
    }

    let idle_timeout = match cli_idle_timeout {
        Some(timeout) => Some(timeout),
        None => match non_empty_env(&get_env, "RIKAITO_IDLE_TIMEOUT") {
            Some(val) => Some(parse_idle_timeout("RIKAITO_IDLE_TIMEOUT", &val)?),
            None => None,
        },
    };

    let allowed_hosts = resolve_allowed_hosts(cli_allowed_hosts, &get_env)?;

    let no_open = match cli_no_open {
        Some(flag) => flag,
        None => match non_empty_env(&get_env, "RIKAITO_NO_OPEN") {
            Some(val) => parse_bool("RIKAITO_NO_OPEN", &val)?,
            None => false,
        },
    };

    let data_dir = resolve_data_dir(cli_data_dir, &get_env)?;
    let session_ttl_days = resolve_session_ttl_days(cli_session_ttl_days, &get_env)?;

    Ok(CommandMode::Serve(ServerConfig {
        port,
        idle_timeout,
        no_open,
        allowed_hosts,
        data_dir,
        session_ttl_days,
    }))
}

fn take_flag_value<'a>(
    args: &'a [String],
    idx: &mut usize,
    arg: &'a str,
    flag: &str,
) -> Result<Option<&'a str>, String> {
    if arg == flag {
        *idx += 1;
        let val = args
            .get(*idx)
            .ok_or_else(|| format!("missing value for {flag}\n{USAGE}"))?;
        return Ok(Some(val.as_str()));
    }
    if let Some(val) = arg
        .strip_prefix(flag)
        .and_then(|rest| rest.strip_prefix('='))
    {
        return Ok(Some(val));
    }
    Ok(None)
}

fn resolve_port<F>(cli_port: Option<u16>, get_env: &F) -> Result<u16, String>
where
    F: Fn(&str) -> Option<String>,
{
    match cli_port {
        Some(port) => Ok(port),
        None => match non_empty_env(get_env, "RIKAITO_PORT") {
            Some(val) => parse_port("RIKAITO_PORT", &val),
            None => Ok(0),
        },
    }
}

fn resolve_allowed_hosts<F>(
    cli_allowed_hosts: Vec<String>,
    get_env: &F,
) -> Result<Vec<String>, String>
where
    F: Fn(&str) -> Option<String>,
{
    let (allowed_hosts, allowed_hosts_source) = if !cli_allowed_hosts.is_empty() {
        (cli_allowed_hosts, "--allow-host")
    } else {
        match non_empty_env(get_env, "RIKAITO_ALLOW_HOSTS") {
            Some(val) => (
                val.split(',')
                    .map(|host| host.trim().to_string())
                    .filter(|host| !host.is_empty())
                    .collect(),
                "RIKAITO_ALLOW_HOSTS",
            ),
            None => (Vec::new(), "--allow-host"),
        }
    };
    for host in &allowed_hosts {
        // A value that looks like another flag was almost certainly a missing
        // argument, and a value that does not parse as an authority can never
        // match a real Host header. Fail at startup instead of silently
        // allowing nothing (or swallowing a following flag).
        if host.starts_with('-')
            || crate::guard::normalize_extra_hosts(std::slice::from_ref(host)).is_empty()
        {
            return Err(format!(
                "invalid {allowed_hosts_source} value {host:?}: expected a host name like example.local\n{USAGE}"
            ));
        }
    }
    Ok(allowed_hosts)
}

fn resolve_data_dir<F>(
    cli_data_dir: Option<Option<PathBuf>>,
    get_env: &F,
) -> Result<Option<PathBuf>, String>
where
    F: Fn(&str) -> Option<String>,
{
    if let Some(dir) = cli_data_dir {
        return Ok(dir);
    }
    if let Some(val) = non_empty_env(get_env, "RIKAITO_DATA_DIR") {
        return parse_data_dir("RIKAITO_DATA_DIR", &val);
    }
    if let Some(home) =
        non_empty_env(get_env, "USERPROFILE").or_else(|| non_empty_env(get_env, "HOME"))
    {
        let mut path = PathBuf::from(home);
        path.push(".rikaito");
        return Ok(Some(path));
    }
    Ok(None)
}

fn resolve_session_ttl_days<F>(cli_ttl_days: Option<u64>, get_env: &F) -> Result<u64, String>
where
    F: Fn(&str) -> Option<String>,
{
    match cli_ttl_days {
        Some(days) => Ok(days),
        None => match non_empty_env(get_env, "RIKAITO_SESSION_TTL_DAYS") {
            Some(val) => parse_session_ttl_days("RIKAITO_SESSION_TTL_DAYS", &val),
            None => Ok(DEFAULT_SESSION_TTL_DAYS),
        },
    }
}

fn non_empty_env<F>(get_env: &F, key: &str) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    get_env(key)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_port(source: &str, raw: &str) -> Result<u16, String> {
    raw.trim()
        .parse::<u16>()
        .map_err(|_| format!("invalid {source} value {raw:?}: expected integer 0..=65535"))
}

fn parse_idle_timeout(source: &str, raw: &str) -> Result<Duration, String> {
    let secs = raw.trim().parse::<u64>().map_err(|_| {
        format!("invalid {source} value {raw:?}: expected positive integer seconds")
    })?;
    if secs == 0 {
        return Err(format!(
            "invalid {source} value {raw:?}: expected positive integer seconds (>= 1)"
        ));
    }
    Ok(Duration::from_secs(secs))
}

fn parse_data_dir(source: &str, raw: &str) -> Result<Option<PathBuf>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!(
            "invalid {source} value {raw:?}: expected a directory path or \"off\""
        ));
    }
    if trimmed.eq_ignore_ascii_case("off") {
        Ok(None)
    } else {
        Ok(Some(PathBuf::from(trimmed)))
    }
}

fn parse_session_ttl_days(source: &str, raw: &str) -> Result<u64, String> {
    let days = raw
        .trim()
        .parse::<u64>()
        .map_err(|_| format!("invalid {source} value {raw:?}: expected positive integer days"))?;
    if days == 0 {
        return Err(format!(
            "invalid {source} value {raw:?}: expected positive integer days (>= 1)"
        ));
    }
    Ok(days)
}

fn parse_bool(source: &str, raw: &str) -> Result<bool, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" => Ok(true),
        "0" | "false" => Ok(false),
        _ => Err(format!(
            "invalid {source} value {raw:?}: expected 1, 0, true, or false"
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    fn env_from<'a>(pairs: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        let map: HashMap<&str, &str> = pairs.iter().copied().collect();
        move |key| map.get(key).map(|v| (*v).to_string())
    }

    #[test]
    fn defaults_to_serve_with_dynamic_port_unlimited_idle_and_browser_open() {
        let mode = parse_args(&args(&[]), env_from(&[])).unwrap();
        assert_eq!(
            mode,
            CommandMode::Serve(ServerConfig {
                port: 0,
                idle_timeout: None,
                no_open: false,
                allowed_hosts: vec![],
                data_dir: None,
                session_ttl_days: 30,
            })
        );
    }

    #[test]
    fn parses_wait_subcommand_and_rejects_extra_or_missing_args() {
        let mode = parse_args(
            &args(&["wait", "http://127.0.0.1:1234/api/wait?turn_id=1"]),
            env_from(&[]),
        )
        .unwrap();
        assert_eq!(
            mode,
            CommandMode::Wait {
                url: "http://127.0.0.1:1234/api/wait?turn_id=1".to_string(),
            }
        );

        assert!(parse_args(&args(&["wait"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["wait", "a", "b"]), env_from(&[])).is_err());
    }

    #[test]
    fn parses_cli_flags_in_separate_and_equals_forms() {
        let mode1 = parse_args(
            &args(&["--port", "18080", "--idle-timeout", "900", "--no-open"]),
            env_from(&[]),
        )
        .unwrap();
        assert_eq!(
            mode1,
            CommandMode::Serve(ServerConfig {
                port: 18080,
                idle_timeout: Some(Duration::from_secs(900)),
                no_open: true,
                allowed_hosts: vec![],
                data_dir: None,
                session_ttl_days: 30,
            })
        );

        let mode2 = parse_args(&args(&["--port=0", "--idle-timeout=30"]), env_from(&[])).unwrap();
        assert_eq!(
            mode2,
            CommandMode::Serve(ServerConfig {
                port: 0,
                idle_timeout: Some(Duration::from_secs(30)),
                no_open: false,
                allowed_hosts: vec![],
                data_dir: None,
                session_ttl_days: 30,
            })
        );
    }

    #[test]
    fn reads_env_vars_and_gives_cli_precedence_over_env() {
        let env_only = parse_args(
            &args(&[]),
            env_from(&[
                ("RIKAITO_PORT", "18080"),
                ("RIKAITO_IDLE_TIMEOUT", "600"),
                ("RIKAITO_NO_OPEN", "1"),
            ]),
        )
        .unwrap();
        assert_eq!(
            env_only,
            CommandMode::Serve(ServerConfig {
                port: 18080,
                idle_timeout: Some(Duration::from_secs(600)),
                no_open: true,
                allowed_hosts: vec![],
                data_dir: None,
                session_ttl_days: 30,
            })
        );

        let cli_wins = parse_args(
            &args(&["--port", "19090", "--idle-timeout", "120", "--no-open"]),
            env_from(&[
                ("RIKAITO_PORT", "not-a-port"),
                ("RIKAITO_IDLE_TIMEOUT", "0"),
                ("RIKAITO_NO_OPEN", "0"),
            ]),
        )
        .unwrap();
        assert_eq!(
            cli_wins,
            CommandMode::Serve(ServerConfig {
                port: 19090,
                idle_timeout: Some(Duration::from_secs(120)),
                no_open: true,
                allowed_hosts: vec![],
                data_dir: None,
                session_ttl_days: 30,
            })
        );

        // Empty env vars are treated as unset
        let empty_env = parse_args(
            &args(&[]),
            env_from(&[
                ("RIKAITO_PORT", "  "),
                ("RIKAITO_IDLE_TIMEOUT", ""),
                ("RIKAITO_NO_OPEN", ""),
            ]),
        )
        .unwrap();
        assert_eq!(empty_env, CommandMode::Serve(ServerConfig::default()));

        // "0" / "false" disables no_open
        let false_env = parse_args(&args(&[]), env_from(&[("RIKAITO_NO_OPEN", "false")])).unwrap();
        assert_eq!(false_env, CommandMode::Serve(ServerConfig::default()));
    }

    #[test]
    fn rejects_invalid_ports_timeouts_booleans_and_unknown_flags() {
        assert!(parse_args(&args(&["--port"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--port", "70000"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--port", "-1"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--port", "abc"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&[]), env_from(&[("RIKAITO_PORT", "99999")])).is_err());

        assert!(parse_args(&args(&["--idle-timeout"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--idle-timeout", "0"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--idle-timeout", "abc"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&[]), env_from(&[("RIKAITO_IDLE_TIMEOUT", "0")])).is_err());

        assert!(parse_args(&args(&[]), env_from(&[("RIKAITO_NO_OPEN", "maybe")])).is_err());
        assert!(parse_args(&args(&["--unknown"]), env_from(&[])).is_err());
    }

    #[test]
    fn parses_allow_host_flags_and_env() {
        let cli = parse_args(
            &args(&["--allow-host", "my-pc.local", "--allow-host=extra.ts.net"]),
            env_from(&[("RIKAITO_ALLOW_HOSTS", "env.local")]),
        )
        .unwrap();
        assert_eq!(
            cli,
            CommandMode::Serve(ServerConfig {
                allowed_hosts: vec!["my-pc.local".to_string(), "extra.ts.net".to_string()],
                ..ServerConfig::default()
            })
        );

        let env_only = parse_args(
            &args(&[]),
            env_from(&[("RIKAITO_ALLOW_HOSTS", " a.local , b.local ,,")]),
        )
        .unwrap();
        assert_eq!(
            env_only,
            CommandMode::Serve(ServerConfig {
                allowed_hosts: vec!["a.local".to_string(), "b.local".to_string()],
                ..ServerConfig::default()
            })
        );

        assert!(parse_args(&args(&["--allow-host"]), env_from(&[])).is_err());
        // A following flag must not be swallowed as a host name, and values
        // that can never parse as an authority are startup errors.
        assert!(parse_args(&args(&["--allow-host", "--no-open"]), env_from(&[])).is_err());
        assert!(
            parse_args(
                &args(&["--allow-host", "http://example.com"]),
                env_from(&[])
            )
            .is_err()
        );
        assert!(parse_args(&args(&["--allow-host="]), env_from(&[])).is_err());
        assert!(parse_args(&args(&[]), env_from(&[("RIKAITO_ALLOW_HOSTS", "http://x")])).is_err());
    }

    #[test]
    fn parses_data_dir_cli_env_off_and_default_home_resolution() {
        let cli_sep = parse_args(
            &args(&["--data-dir", "/tmp/rikaito-cli"]),
            env_from(&[("RIKAITO_DATA_DIR", "/tmp/rikaito-env")]),
        )
        .unwrap();
        assert_eq!(
            cli_sep,
            CommandMode::Serve(ServerConfig {
                data_dir: Some(PathBuf::from("/tmp/rikaito-cli")),
                ..ServerConfig::default()
            })
        );

        let cli_eq = parse_args(
            &args(&["--data-dir=/tmp/rikaito-eq"]),
            env_from(&[("RIKAITO_DATA_DIR", "off")]),
        )
        .unwrap();
        assert_eq!(
            cli_eq,
            CommandMode::Serve(ServerConfig {
                data_dir: Some(PathBuf::from("/tmp/rikaito-eq")),
                ..ServerConfig::default()
            })
        );

        let env_only = parse_args(
            &args(&[]),
            env_from(&[
                ("RIKAITO_DATA_DIR", "/tmp/rikaito-env"),
                ("USERPROFILE", r"C:\Users\alice"),
            ]),
        )
        .unwrap();
        assert_eq!(
            env_only,
            CommandMode::Serve(ServerConfig {
                data_dir: Some(PathBuf::from("/tmp/rikaito-env")),
                ..ServerConfig::default()
            })
        );

        let cli_off = parse_args(
            &args(&["--data-dir", "OFF"]),
            env_from(&[
                ("RIKAITO_DATA_DIR", "/tmp/rikaito-env"),
                ("USERPROFILE", r"C:\Users\alice"),
            ]),
        )
        .unwrap();
        assert_eq!(cli_off, CommandMode::Serve(ServerConfig::default()));

        let env_off = parse_args(
            &args(&[]),
            env_from(&[
                ("RIKAITO_DATA_DIR", "off"),
                ("USERPROFILE", r"C:\Users\alice"),
            ]),
        )
        .unwrap();
        assert_eq!(env_off, CommandMode::Serve(ServerConfig::default()));

        let from_userprofile = parse_args(
            &args(&[]),
            env_from(&[("USERPROFILE", r"C:\Users\alice"), ("HOME", "/home/alice")]),
        )
        .unwrap();
        let mut expected_userprofile = PathBuf::from(r"C:\Users\alice");
        expected_userprofile.push(".rikaito");
        assert_eq!(
            from_userprofile,
            CommandMode::Serve(ServerConfig {
                data_dir: Some(expected_userprofile),
                ..ServerConfig::default()
            })
        );

        let from_home = parse_args(&args(&[]), env_from(&[("HOME", "/home/alice")])).unwrap();
        let mut expected_home = PathBuf::from("/home/alice");
        expected_home.push(".rikaito");
        assert_eq!(
            from_home,
            CommandMode::Serve(ServerConfig {
                data_dir: Some(expected_home),
                ..ServerConfig::default()
            })
        );

        assert!(parse_args(&args(&["--data-dir"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--data-dir="]), env_from(&[])).is_err());
    }

    #[test]
    fn parses_session_ttl_days_and_rejects_invalid_values() {
        let cli_sep = parse_args(
            &args(&["--session-ttl-days", "7"]),
            env_from(&[("RIKAITO_SESSION_TTL_DAYS", "0")]),
        )
        .unwrap();
        assert_eq!(
            cli_sep,
            CommandMode::Serve(ServerConfig {
                session_ttl_days: 7,
                ..ServerConfig::default()
            })
        );

        let cli_eq = parse_args(&args(&["--session-ttl-days=90"]), env_from(&[])).unwrap();
        assert_eq!(
            cli_eq,
            CommandMode::Serve(ServerConfig {
                session_ttl_days: 90,
                ..ServerConfig::default()
            })
        );

        let env_only =
            parse_args(&args(&[]), env_from(&[("RIKAITO_SESSION_TTL_DAYS", "14")])).unwrap();
        assert_eq!(
            env_only,
            CommandMode::Serve(ServerConfig {
                session_ttl_days: 14,
                ..ServerConfig::default()
            })
        );

        assert!(parse_args(&args(&["--session-ttl-days"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--session-ttl-days", "0"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["--session-ttl-days", "abc"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&[]), env_from(&[("RIKAITO_SESSION_TTL_DAYS", "0")])).is_err());
        assert!(parse_args(&args(&[]), env_from(&[("RIKAITO_SESSION_TTL_DAYS", "abc")])).is_err());
    }

    #[test]
    fn shared_server_flags_override_environment_in_both_modes() {
        let flags = [
            "--port=9876",
            "--port",
            " 0 ",
            "--allow-host",
            " my-pc.local ",
            "--allow-host=extra.ts.net",
            "--data-dir=off",
            "--data-dir",
            " configured ",
            "--session-ttl-days",
            "4",
            "--session-ttl-days=15",
        ];
        let env = [
            ("RIKAITO_PORT", "invalid"),
            ("RIKAITO_ALLOW_HOSTS", "invalid/host"),
            ("RIKAITO_DATA_DIR", "off"),
            ("RIKAITO_SESSION_TTL_DAYS", "invalid"),
        ];
        let mut history_flags = vec!["serve-history"];
        history_flags.extend(flags);
        for input in [&flags[..], history_flags.as_slice()] {
            let (port, hosts, data_dir, ttl_days) =
                match parse_args(&args(input), env_from(&env)).unwrap() {
                    CommandMode::Serve(config) => (
                        config.port,
                        config.allowed_hosts,
                        config.data_dir.unwrap(),
                        config.session_ttl_days,
                    ),
                    CommandMode::ServeHistory(config) => (
                        config.port,
                        config.allowed_hosts,
                        config.data_dir,
                        config.session_ttl_days,
                    ),
                    other => panic!("unexpected mode: {other:?}"),
                };
            assert_eq!(port, 0);
            assert_eq!(hosts, ["my-pc.local", "extra.ts.net"]);
            assert_eq!(data_dir, PathBuf::from("configured"));
            assert_eq!(ttl_days, 15);
        }
    }

    #[test]
    fn history_mode_rejects_live_only_flags_and_ignores_live_only_env() {
        for flag in ["--no-open", "--idle-timeout", "--idle-timeout=7"] {
            assert_eq!(
                parse_args(&args(&["serve-history", flag]), env_from(&[])),
                Err(format!("unknown argument: {flag}\n{USAGE}")),
            );
        }
        assert!(matches!(
            parse_args(
                &args(&["serve-history", "--data-dir=history"]),
                env_from(&[("RIKAITO_IDLE_TIMEOUT", "bad"), ("RIKAITO_NO_OPEN", "bad"),])
            ),
            Ok(CommandMode::ServeHistory(_))
        ));
    }

    #[test]
    fn server_modes_preserve_validation_error_order() {
        let env = [
            ("RIKAITO_ALLOW_HOSTS", "invalid/host"),
            ("RIKAITO_IDLE_TIMEOUT", "bad"),
            ("RIKAITO_SESSION_TTL_DAYS", "0"),
            ("RIKAITO_DATA_DIR", "off"),
        ];
        let live_error = parse_args(&args(&[]), env_from(&env)).unwrap_err();
        assert_eq!(
            live_error,
            "invalid RIKAITO_IDLE_TIMEOUT value \"bad\": expected positive integer seconds"
        );

        let history_hosts_error =
            parse_args(&args(&["serve-history"]), env_from(&env)).unwrap_err();
        assert!(history_hosts_error.starts_with("invalid RIKAITO_ALLOW_HOSTS value"));
        let history_ttl_error = parse_args(
            &args(&["serve-history", "--allow-host=example.local"]),
            env_from(&env),
        )
        .unwrap_err();
        assert_eq!(
            history_ttl_error,
            "invalid RIKAITO_SESSION_TTL_DAYS value \"0\": expected positive integer days (>= 1)"
        );
    }

    #[test]
    fn parses_serve_history_and_rejects_off_data_dir() {
        let mode = parse_args(
            &args(&[
                "serve-history",
                "--port",
                "18181",
                "--data-dir=/tmp/history",
                "--allow-host",
                "my-pc.local",
                "--allow-host=extra.ts.net",
                "--session-ttl-days",
                "15",
            ]),
            env_from(&[]),
        )
        .unwrap();
        assert_eq!(
            mode,
            CommandMode::ServeHistory(HistoryConfig {
                port: 18181,
                data_dir: PathBuf::from("/tmp/history"),
                allowed_hosts: vec!["my-pc.local".to_string(), "extra.ts.net".to_string()],
                session_ttl_days: 15,
            })
        );

        let from_env = parse_args(
            &args(&["serve-history"]),
            env_from(&[
                ("RIKAITO_PORT", "19000"),
                ("USERPROFILE", r"C:\Users\bob"),
                ("RIKAITO_ALLOW_HOSTS", "box.local"),
                ("RIKAITO_SESSION_TTL_DAYS", "45"),
            ]),
        )
        .unwrap();
        let mut expected_dir = PathBuf::from(r"C:\Users\bob");
        expected_dir.push(".rikaito");
        assert_eq!(
            from_env,
            CommandMode::ServeHistory(HistoryConfig {
                port: 19000,
                data_dir: expected_dir,
                allowed_hosts: vec!["box.local".to_string()],
                session_ttl_days: 45,
            })
        );

        let err_cli_off = parse_args(
            &args(&["serve-history", "--data-dir", "off"]),
            env_from(&[("USERPROFILE", r"C:\Users\bob")]),
        )
        .unwrap_err();
        assert!(err_cli_off.contains("persistence is off"));

        let err_env_off = parse_args(
            &args(&["serve-history"]),
            env_from(&[("RIKAITO_DATA_DIR", "off")]),
        )
        .unwrap_err();
        assert!(err_env_off.contains("persistence is off"));

        assert!(parse_args(&args(&["serve-history"]), env_from(&[])).is_err());
        assert!(parse_args(&args(&["serve-history", "--no-open"]), env_from(&[])).is_err());
        assert!(
            parse_args(
                &args(&[
                    "serve-history",
                    "--data-dir",
                    "/tmp/h",
                    "--allow-host",
                    "http://bad"
                ]),
                env_from(&[])
            )
            .is_err()
        );
    }
}
