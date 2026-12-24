use std::net::IpAddr;
use std::process::Stdio;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionTask {
    pub investigation_id: String,
    pub mode: String,
    pub platform: String,
    pub source_url: String,
    pub username: Option<String>,
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NormalizedRecord {
    pub record_id: String,
    pub investigation_id: String,
    pub platform: String,
    pub source_type: String,
    pub source_url: String,
    pub username: Option<String>,
    pub display_name: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub published_at: Option<String>,
    pub collected_at: String,
    pub collection_method: String,
    pub authorization_status: String,
    pub metadata: Value,
    pub evidence: Vec<Value>,
}

/// Validates a URL and blocks SSRF targets (localhost, loopback, private/link-local IPs, non-http(s) schemes).
pub fn validate_public_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL cannot be empty".to_string());
    }
    let lower = trimmed.to_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }

    let without_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or("");
    let host_port = without_scheme
        .split(&['/', '?', '#'][..])
        .next()
        .unwrap_or("");
    let authority = host_port.rsplit('@').next().unwrap_or("");
    let host = if authority.starts_with('[') {
        authority
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
            .to_lowercase()
    } else {
        authority.split(':').next().unwrap_or("").to_lowercase()
    };

    if host.is_empty() {
        return Err("Missing host in URL".to_string());
    }

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "metadata.google.internal"
    {
        return Err(format!("Blocked local/internal host: {host}"));
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_or_reserved_ip(ip) {
            return Err(format!("Blocked private or reserved IP address: {ip}"));
        }
    }

    Ok(trimmed.to_string())
}

/// Validates a URL and performs DNS resolution to block DNS-rebinding SSRF targets.
pub async fn validate_public_url_dns(raw: &str) -> Result<String, String> {
    let validated = validate_public_url(raw)?;
    let without_scheme = validated.split_once("://").map(|(_, r)| r).unwrap_or("");
    let host_port = without_scheme.split(&['/', '?', '#'][..]).next().unwrap_or("");
    let authority = host_port.rsplit('@').next().unwrap_or("");
    let host = if authority.starts_with('[') {
        authority
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
    } else {
        authority.split(':').next().unwrap_or("")
    };

    if host.parse::<IpAddr>().is_err() {
        let addrs = tokio::net::lookup_host(format!("{host}:80"))
            .await
            .map_err(|e| format!("DNS resolution failed for {host}: {e}"))?;
        let mut resolved_any = false;
        for sa in addrs {
            resolved_any = true;
            if is_private_or_reserved_ip(sa.ip()) {
                return Err(format!("Blocked host resolving to private/reserved IP: {host} -> {}", sa.ip()));
            }
        }
        if !resolved_any {
            return Err(format!("DNS resolution returned no addresses for {host}"));
        }
    }

    Ok(validated)
}

fn is_private_or_reserved_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
                || v6
                    .to_ipv4_mapped()
                    .map(|v4| is_private_or_reserved_ip(IpAddr::V4(v4)))
                    .unwrap_or(false)
                || (v6.segments()[0] & 0xffc0) == 0xfec0
        }
    }
}

/// Detects the platform identifier from a URL.
pub fn detect_platform_from_url(url: &str) -> &'static str {
    let lower = url.to_lowercase();
    if lower.contains("github.com") {
        "github"
    } else if lower.contains("gitlab.com") {
        "gitlab"
    } else if lower.contains("reddit.com") {
        "reddit"
    } else if lower.contains("youtube.com") || lower.contains("youtu.be") {
        "youtube"
    } else if lower.contains("instagram.com") {
        "instagram"
    } else if lower.contains("twitter.com") || lower.contains("x.com") {
        "x"
    } else if lower.contains("linkedin.com") {
        "linkedin"
    } else if lower.contains("facebook.com") {
        "facebook"
    } else if lower.contains("tiktok.com") {
        "tiktok"
    } else if lower.contains("pypi.org") {
        "pypi"
    } else if lower.contains("npmjs.com") {
        "npm"
    } else if lower.contains("codeberg.org") {
        "codeberg"
    } else if lower.contains("bitbucket.org") {
        "bitbucket"
    } else if lower.contains("sourceforge.net") {
        "sourceforge"
    } else if lower.contains("news.ycombinator.com") {
        "hackernews"
    } else if lower.contains("stackoverflow.com") {
        "stackoverflow"
    } else if lower.contains("bsky.app") {
        "bluesky"
    } else if lower.contains("mastodon.") {
        "mastodon"
    } else if lower.contains("web.archive.org") || lower.contains("archive.org") {
        "internet_archive"
    } else if lower.contains("wikidata.org") {
        "wikidata"
    } else if lower.contains("commons.wikimedia.org") {
        "wikimedia_commons"
    } else if lower.contains("openalex.org") {
        "openalex"
    } else if lower.contains("crossref.org") {
        "crossref"
    } else if lower.contains("openstreetmap.org") {
        "openstreetmap"
    } else if lower.contains("gdeltproject.org") {
        "gdelt"
    } else if lower.contains("news.google.com") {
        "google_news"
    } else if lower.contains("t.me/") {
        "telegram"
    } else if lower.contains("twitch.tv") {
        "twitch"
    } else if lower.contains("vimeo.com") {
        "vimeo"
    } else if lower.contains("dailymotion.com") {
        "dailymotion"
    } else if lower.contains("flickr.com") {
        "flickr"
    } else if lower.contains("unsplash.com") {
        "unsplash"
    } else if lower.ends_with(".xml") || lower.contains("/rss") || lower.contains("/feed") {
        "rss"
    } else if lower.contains("sitemap") {
        "sitemap"
    } else {
        "website"
    }
}

/// Deterministic SHA-256 content hash for duplicate detection.
pub fn compute_content_hash(platform: &str, source_url: &str, title: Option<&str>, description: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(platform.as_bytes());
    hasher.update(b"|");
    hasher.update(source_url.as_bytes());
    hasher.update(b"|");
    hasher.update(title.unwrap_or("").as_bytes());
    hasher.update(b"|");
    hasher.update(description.unwrap_or("").as_bytes());
    hex::encode(hasher.finalize())
}

/// Invokes the Python OSINT collection engine (`python_osint/cli.py`) for a single task.
pub async fn run_python_collector(task: &CollectionTask) -> Result<Vec<NormalizedRecord>, String> {
    let python_bin = std::env::var("OSINT_PYTHON_BIN")
        .unwrap_or_else(|_| "/home/purn/face/nano/bin/python3".to_string());
    let script_path = std::env::var("OSINT_COLLECTOR_SCRIPT")
        .unwrap_or_else(|_| "python_osint/cli.py".to_string());

    let mut child = Command::new(&python_bin)
        .arg(&script_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn Python collector ({python_bin}): {e}"))?;

    let payload = serde_json::to_vec(task).map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&payload).await.map_err(|e| e.to_string())?;
    }

    let output = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| "Python collector timed out after 60s".to_string())?
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Python collector exited with {}: {}", output.status, err));
    }

    let records: Vec<NormalizedRecord> = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid JSON from Python collector: {e}"))?;
    Ok(records)
}

/// Invokes `python_osint/live_search.py` to query live public connectors in parallel.
pub async fn run_python_live_search(query: &str) -> Result<Vec<NormalizedRecord>, String> {
    let python_bin = std::env::var("OSINT_PYTHON_BIN")
        .unwrap_or_else(|_| "/home/purn/face/nano/bin/python3".to_string());
    let script_path = std::env::var("OSINT_LIVE_SEARCH_SCRIPT")
        .unwrap_or_else(|_| "python_osint/live_search.py".to_string());

    let mut child = Command::new(&python_bin)
        .arg(&script_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to spawn Python live search ({python_bin}): {e}"))?;

    let payload = serde_json::to_vec(&serde_json::json!({ "query": query }))
        .map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(&payload).await.map_err(|e| e.to_string())?;
    }

    let output = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| "Python live search timed out after 60s".to_string())?
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Python live search exited with {}: {}", output.status, err));
    }

    let records: Vec<NormalizedRecord> = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid JSON from Python live search: {e}"))?;
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_public_url_blocks_ssrf() {
        assert!(validate_public_url("http://localhost:8080/admin").is_err());
        assert!(validate_public_url("http://127.0.0.1/secret").is_err());
        assert!(validate_public_url("http://10.0.0.1/internal").is_err());
        assert!(validate_public_url("http://192.168.1.1").is_err());
        assert!(validate_public_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_public_url("http://[::1]/admin").is_err());
        assert!(validate_public_url("http://[::ffff:127.0.0.1]/secret").is_err());
        assert!(validate_public_url("http://[::ffff:169.254.169.254]/latest/meta-data/").is_err());
        assert!(validate_public_url("file:///etc/passwd").is_err());
        assert!(validate_public_url("https://github.com/rust-lang").is_ok());
    }

    #[test]
    fn test_detect_platform_from_url() {
        assert_eq!(detect_platform_from_url("https://github.com/torvalds"), "github");
        assert_eq!(detect_platform_from_url("https://www.reddit.com/r/rust/"), "reddit");
        assert_eq!(detect_platform_from_url("https://www.youtube.com/@rust"), "youtube");
        assert_eq!(detect_platform_from_url("https://example.com/feed.xml"), "rss");
        assert_eq!(detect_platform_from_url("https://example.com/about"), "website");
    }

    #[test]
    fn test_compute_content_hash_deterministic() {
        let h1 = compute_content_hash("github", "https://github.com/a", Some("A"), Some("Bio"));
        let h2 = compute_content_hash("github", "https://github.com/a", Some("A"), Some("Bio"));
        let h3 = compute_content_hash("github", "https://github.com/b", Some("A"), Some("Bio"));
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);
    }
}

