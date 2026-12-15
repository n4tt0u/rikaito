//! Host / Origin validation for the local HTTP server.
//!
//! The server binds to 127.0.0.1 only, but a browser page from any origin can
//! still reach it (DNS rebinding, cross-origin form/fetch posts). These pure
//! functions decide whether a request's `Host` and `Origin` headers belong to
//! the trusted access paths: the local browser on this machine and Tailscale
//! Serve hostnames inside the user's tailnet. See the threat model in
//! `docs/architecture.md`.

/// Custom header that non-browser clients (and the bundled web UI as a second
/// factor) send on state-changing requests when no `Origin` is available.
pub const REQUEST_HEADER_NAME: &str = "x-rikaito-request";
pub const REQUEST_HEADER_VALUE: &str = "1";

const BUILTIN_ALLOWED_HOSTS: [&str; 3] = ["127.0.0.1", "localhost", "::1"];
const TAILNET_HOST_SUFFIX: &str = ".ts.net";

/// An authority (`host[:port]`) with the host normalized for comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Authority {
    host: String,
    port: Option<u16>,
}

/// Parses and normalizes an authority from a `Host` header value or the
/// authority part of an `Origin`. Returns `None` for malformed values.
fn parse_authority(raw: &str) -> Option<Authority> {
    let raw = raw.trim();
    if raw.is_empty() || raw.chars().any(|c| c.is_whitespace() || "/@?#".contains(c)) {
        return None;
    }
    let (host_raw, port) = if let Some(rest) = raw.strip_prefix('[') {
        // Bracketed IPv6 literal, optionally followed by :port.
        let close = rest.find(']')?;
        let host = &rest[..close];
        let tail = &rest[close + 1..];
        let port = if tail.is_empty() {
            None
        } else {
            Some(tail.strip_prefix(':')?.parse::<u16>().ok()?)
        };
        (host.to_string(), port)
    } else {
        match raw.rsplit_once(':') {
            Some((host, port_raw)) if !host.contains(':') => {
                (host.to_string(), Some(port_raw.parse::<u16>().ok()?))
            }
            _ => (raw.to_string(), None),
        }
    };
    let host = host_raw.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._:".contains(c))
    {
        return None;
    }
    Some(Authority { host, port })
}

fn host_is_allowed(host: &str, extra_hosts: &[String]) -> bool {
    BUILTIN_ALLOWED_HOSTS.contains(&host)
        || host.ends_with(TAILNET_HOST_SUFFIX)
        || extra_hosts.iter().any(|extra| extra == host)
}

/// Normalizes configured extra hosts the same way request hosts are
/// normalized, dropping entries that do not parse.
pub fn normalize_extra_hosts(raw_hosts: &[String]) -> Vec<String> {
    raw_hosts
        .iter()
        .filter_map(|raw| parse_authority(raw).map(|authority| authority.host))
        .collect()
}

/// Whether the request's `Host` header names an allowed host. A missing or
/// malformed `Host` is rejected. The port is not a trust signal (the server
/// binds loopback and Tailscale Serve forwards from a different port), so it
/// is ignored here.
pub fn host_allowed(host_header: Option<&str>, extra_hosts: &[String]) -> bool {
    match host_header.and_then(parse_authority) {
        Some(authority) => host_is_allowed(&authority.host, extra_hosts),
        None => false,
    }
}

fn default_port(scheme: &str) -> Option<u16> {
    match scheme {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    }
}

/// Parses an `Origin` header into (scheme, authority). `Origin: null` and
/// malformed values return `None`.
fn parse_origin(raw: &str) -> Option<(String, Authority)> {
    let raw = raw.trim();
    let (scheme, rest) = raw.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    default_port(&scheme)?; // only http / https origins are meaningful here
    if rest.contains('/') {
        return None;
    }
    Some((scheme, parse_authority(rest)?))
}

/// Whether a state-changing request (the POST endpoints) may proceed.
///
/// Passes when either credential is present and valid:
/// - an `Origin` header whose authority matches the request's `Host`
///   authority (same-origin), or
/// - the custom request header, for clients that cannot send `Origin`.
pub fn state_change_allowed(
    host_header: Option<&str>,
    origin_header: Option<&str>,
    has_request_header: bool,
) -> bool {
    if has_request_header {
        return true;
    }
    let (host_authority, origin) = match (host_header.and_then(parse_authority), origin_header) {
        (Some(host_authority), Some(origin)) => (host_authority, origin),
        _ => return false,
    };
    let Some((scheme, origin_authority)) = parse_origin(origin) else {
        return false;
    };
    if origin_authority.host != host_authority.host {
        return false;
    }
    // A portless authority takes the Origin scheme's default port on both
    // sides. The server speaks HTTP itself, but a TLS-terminating proxy
    // (Tailscale Serve on 443) forwards a portless Host together with an
    // https Origin, and that pair must still count as same-origin. The cost
    // is that http://host and https://host on their default ports are not
    // distinguished; both would be local apps of the same user, which the
    // threat model places inside the trust boundary.
    let fallback = default_port(&scheme);
    origin_authority.port.or(fallback) == host_authority.port.or(fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extras(hosts: &[&str]) -> Vec<String> {
        normalize_extra_hosts(&hosts.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn host_allows_loopback_names_with_any_port() {
        assert!(host_allowed(Some("127.0.0.1"), &[]));
        assert!(host_allowed(Some("127.0.0.1:18080"), &[]));
        assert!(host_allowed(Some("localhost"), &[]));
        assert!(host_allowed(Some("LOCALHOST:5173"), &[]));
        assert!(host_allowed(Some("[::1]:18080"), &[]));
    }

    #[test]
    fn host_allows_tailnet_names_and_trailing_dot() {
        assert!(host_allowed(Some("w6rzmy7pal.tail566023.ts.net:8443"), &[]));
        assert!(host_allowed(Some("w6rzmy7pal.tail566023.ts.net"), &[]));
        assert!(host_allowed(Some("127.0.0.1."), &[]));
    }

    #[test]
    fn host_rejects_attacker_domains_and_missing_host() {
        assert!(!host_allowed(Some("evil.example"), &[]));
        assert!(!host_allowed(Some("evil.example:18080"), &[]));
        assert!(!host_allowed(Some("127.0.0.1.evil.example"), &[]));
        assert!(!host_allowed(Some("notts.net"), &[]));
        assert!(!host_allowed(Some(""), &[]));
        assert!(!host_allowed(None, &[]));
    }

    #[test]
    fn host_allows_configured_extra_hosts_only() {
        let extra = extras(&["My-PC.local:9999"]);
        assert!(host_allowed(Some("my-pc.local"), &extra));
        assert!(host_allowed(Some("my-pc.local:18080"), &extra));
        assert!(!host_allowed(Some("other.local"), &extra));
    }

    #[test]
    fn state_change_allows_same_origin() {
        assert!(state_change_allowed(
            Some("127.0.0.1:18080"),
            Some("http://127.0.0.1:18080"),
            false
        ));
        assert!(state_change_allowed(
            Some("w6rzmy7pal.tail566023.ts.net:8443"),
            Some("https://w6rzmy7pal.tail566023.ts.net:8443"),
            false
        ));
        // Default ports may be omitted on either side.
        assert!(state_change_allowed(
            Some("localhost"),
            Some("http://localhost"),
            false
        ));
        assert!(state_change_allowed(
            Some("localhost:80"),
            Some("http://localhost"),
            false
        ));
    }

    #[test]
    fn state_change_rejects_cross_origin_and_null_origin() {
        assert!(!state_change_allowed(
            Some("127.0.0.1:18080"),
            Some("http://evil.example"),
            false
        ));
        assert!(!state_change_allowed(
            Some("127.0.0.1:18080"),
            Some("http://127.0.0.1:9999"),
            false
        ));
        assert!(!state_change_allowed(
            Some("127.0.0.1:18080"),
            Some("null"),
            false
        ));
        assert!(state_change_allowed(
            Some("localhost:443"),
            Some("https://localhost"),
            false
        ));
        // Tailscale Serve on the standard HTTPS port forwards a portless
        // Host with a portless https Origin: same-origin.
        assert!(state_change_allowed(
            Some("w6rzmy7pal.tail566023.ts.net"),
            Some("https://w6rzmy7pal.tail566023.ts.net"),
            false
        ));
    }

    #[test]
    fn state_change_requires_origin_or_request_header() {
        assert!(!state_change_allowed(Some("127.0.0.1:18080"), None, false));
        assert!(state_change_allowed(Some("127.0.0.1:18080"), None, true));
        // A request header never rescues a mismatched Origin on its own path:
        // it is an independent credential, so it passes even with a bad Origin.
        assert!(state_change_allowed(
            Some("127.0.0.1:18080"),
            Some("http://evil.example"),
            true
        ));
    }
}
