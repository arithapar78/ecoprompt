//! Opt-in anonymous token-savings counts, sent only when the user clicks Optimize in the main
//! window, or Insert on an optimized result (floating widget or menu bar panel).
//!
//! What is sent: a random anonymous ID, timestamps, token and character COUNTS, the
//! optimization level, platform, source, action, outcome and app version. Never prompt or
//! clipboard text, app names, window titles or URLs: `Event` has no field that could hold
//! them, and the command takes numbers only.
//!
//! Off until the user chooses (`settings.share_token_counts`). While off, nothing is queued
//! and no request is made. Events are queued on disk (atomic writes) so they survive
//! restarts and offline use, capped at 500; the server de-duplicates by `eventId`, so a
//! retry after a lost response never double counts.

use crate::{fsutil, settings};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::hash::{BuildHasher, Hasher};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub const ENDPOINT: &str = "https://trackoptimizationevent-5rbyyypj3a-ue.a.run.app";
pub const QUEUE_CAP: usize = 500;
const RETRY_EVERY: Duration = Duration::from_secs(15 * 60);
const SEEN_CAP: usize = 200;
const BATCH: usize = 50;
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_TOKENS: u64 = 99_999;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub user_id: String,
    pub event_id: String,
    pub timestamp: String,
    pub date: String,
    pub month: String,
    pub original_tokens: u64,
    pub optimized_tokens: u64,
    pub tokens_saved: u64,
    pub reduction_percent: f64,
    pub original_characters: u64,
    pub optimized_characters: u64,
    pub characters_saved: u64,
    pub optimization_mode: String,
    pub platform: String,
    pub source: String,
    pub action: String,
    /// Only on an Insert: the server rejects it with action "optimize".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub insert_outcome: Option<String>,
    pub app_version: String,
    /// Token counter used for the counts: 2 = ceil(chars / 4), same as the extension.
    /// Events queued by older builds lack it and used the same formula, so they read as 2.
    #[serde(default = "counter_version_default")]
    pub counter_version: u32,
}

pub const COUNTER_VERSION: u32 = 2;
fn counter_version_default() -> u32 { COUNTER_VERSION }

/// What the webview reports after an Insert, or an Optimize in the main window: numbers and two short labels, nothing else.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InsertInput {
    pub original_tokens: u64,
    pub optimized_tokens: u64,
    pub original_chars: u64,
    pub optimized_chars: u64,
    /// "app" (main window), "widget" or "menubar".
    pub source: String,
    /// "optimized" for "app"; "inserted" or "copied" for the others.
    pub outcome: String,
    /// Opaque hash of (original, optimized) made in the webview, to count the same
    /// optimized text once. Kept in memory only, never sent.
    pub dedupe_key: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct Persist {
    anon_id: String,
    total_tokens_saved: u64,
    total_inserts: u64,
    queue: Vec<Event>,
}

struct Inner {
    p: Persist,
    seen: VecDeque<String>,
    last_attempt: Option<Instant>,
    sending: bool,
}

pub struct Telemetry {
    path: PathBuf,
    inner: Mutex<Inner>,
}

// ── Pure helpers (unit tested) ───────────────────────────────────────────────

fn random_u64() -> u64 {
    // RandomState is seeded from the OS RNG; two draws avoid a dependency for one ID.
    std::collections::hash_map::RandomState::new().build_hasher().finish()
}

pub fn new_anon_id() -> String {
    format!("eco_{:016x}", random_u64())
}

pub fn new_event_id(now_ms: i64) -> String {
    format!("evt_{now_ms}_{:06x}", random_u64() & 0xff_ffff)
}

pub fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "desktop-mac"
    } else if cfg!(target_os = "windows") {
        "desktop-windows"
    } else {
        "desktop-linux"
    }
}

/// Validate the numbers and labels and build the event. `now` is passed in for tests.
pub fn build_event(
    i: &InsertInput,
    anon_id: &str,
    event_id: String,
    now: chrono::DateTime<chrono::Utc>,
    app_version: &str,
) -> Result<Event, String> {
    // The server accepts a fixed list of sources that has no "app", and drops events with any
    // other label. "unknown" is on it; action "optimize" from a desktop platform is what marks
    // these as coming from the main window.
    let (source, action, insert_outcome) = match (i.source.as_str(), i.outcome.as_str()) {
        ("app", "optimized") => ("unknown", "optimize", None),
        ("widget" | "menubar", "inserted" | "copied") => (i.source.as_str(), "insert", Some(i.outcome.clone())),
        _ => return Err("bad source or outcome".into()),
    };
    if i.original_tokens > MAX_TOKENS || i.optimized_tokens > MAX_TOKENS || i.original_tokens == 0 {
        return Err("token count out of range".into());
    }
    let saved = i.original_tokens.saturating_sub(i.optimized_tokens);
    let pct = ((saved as f64 / i.original_tokens as f64) * 10_000.0).round() / 100.0;
    let ts = now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    Ok(Event {
        user_id: anon_id.to_string(),
        event_id,
        date: ts[..10].to_string(),
        month: ts[..7].to_string(),
        timestamp: ts,
        original_tokens: i.original_tokens,
        optimized_tokens: i.optimized_tokens,
        tokens_saved: saved,
        reduction_percent: pct,
        original_characters: i.original_chars,
        optimized_characters: i.optimized_chars,
        characters_saved: i.original_chars.saturating_sub(i.optimized_chars),
        optimization_mode: "balanced".into(),
        platform: platform().into(),
        source: source.into(),
        action: action.into(),
        insert_outcome,
        app_version: app_version.chars().take(32).collect(),
        counter_version: COUNTER_VERSION,
    })
}

/// Append and drop the oldest beyond the cap.
pub fn enqueue(queue: &mut Vec<Event>, ev: Event) {
    queue.push(ev);
    if queue.len() > QUEUE_CAP {
        let extra = queue.len() - QUEUE_CAP;
        queue.drain(0..extra);
    }
}

/// True if this key was already counted; remembers it otherwise (bounded).
pub fn seen_before(seen: &mut VecDeque<String>, key: &str) -> bool {
    if seen.iter().any(|k| k == key) {
        return true;
    }
    seen.push_back(key.to_string());
    if seen.len() > SEEN_CAP {
        seen.pop_front();
    }
    false
}

#[derive(Debug, PartialEq)]
pub enum SendResult {
    Sent,
    /// The server will never accept it (bad request): drop it.
    Drop,
    /// Offline, rate limited or server trouble: keep and retry later.
    Retry,
}

pub fn classify(status: Option<u16>) -> SendResult {
    match status {
        Some(200..=299) => SendResult::Sent,
        Some(400) | Some(413) | Some(422) => SendResult::Drop,
        _ => SendResult::Retry,
    }
}

/// Periodic retry gate (an Insert always tries immediately).
pub fn retry_due(since_last: Option<Duration>, queue_len: usize) -> bool {
    queue_len > 0 && since_last.map(|d| d >= RETRY_EVERY).unwrap_or(true)
}

// ── State ────────────────────────────────────────────────────────────────────

impl Telemetry {
    pub fn new(dir: &std::path::Path) -> Self {
        let path = dir.join("telemetry.json");
        let mut p: Persist = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        if p.anon_id.is_empty() {
            p.anon_id = new_anon_id();
        }
        let t = Self { path, inner: Mutex::new(Inner { p, seen: VecDeque::new(), last_attempt: None, sending: false }) };
        t.save(&t.inner.lock().unwrap());
        t
    }

    fn save(&self, g: &Inner) {
        if let Ok(b) = serde_json::to_vec(&g.p) {
            if let Err(e) = fsutil::write_atomic(&self.path, &b) {
                log::warn!("telemetry: could not save state: {e}");
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// None = not asked yet.
    consent: Option<bool>,
    total_tokens_saved: u64,
    total_inserts: u64,
    queue_len: usize,
    anon_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recorded {
    counted: bool,
}

fn consent(app: &AppHandle) -> Option<bool> {
    settings::load(&crate::settings_path(app)).share_token_counts
}

#[tauri::command]
pub fn telemetry_status(app: AppHandle) -> Status {
    let t = app.state::<Telemetry>();
    let g = t.inner.lock().unwrap();
    Status {
        consent: consent(&app),
        total_tokens_saved: g.p.total_tokens_saved,
        total_inserts: g.p.total_inserts,
        queue_len: g.p.queue.len(),
        anon_id: g.p.anon_id.clone(),
    }
}

/// Called by the webview after each Insert result and each Optimize in the main window. Always updates the local totals (once
/// per distinct optimized text). Queues and sends only when the user opted in.
#[tauri::command]
pub fn telemetry_record(app: AppHandle, input: InsertInput) -> Result<Recorded, String> {
    let t = app.state::<Telemetry>();
    let now = chrono::Utc::now();
    let share = consent(&app);
    let (counted, queued) = {
        let mut g = t.inner.lock().unwrap();
        if seen_before(&mut g.seen, &input.dedupe_key) {
            (false, false)
        } else {
            let saved = input.original_tokens.saturating_sub(input.optimized_tokens);
            g.p.total_tokens_saved = g.p.total_tokens_saved.saturating_add(saved);
            g.p.total_inserts = g.p.total_inserts.saturating_add(1);
            let mut queued = false;
            if share == Some(true) {
                let ev = match build_event(&input, &g.p.anon_id.clone(), new_event_id(now.timestamp_millis()), now, env!("CARGO_PKG_VERSION")) {
                    Ok(e) => e,
                    Err(e) => {
                        t.save(&g);
                        log::warn!("telemetry: event rejected locally: {e}");
                        return Err(e);
                    }
                };
                enqueue(&mut g.p.queue, ev);
                queued = true;
                log::info!("telemetry: event queued (queue {})", g.p.queue.len());
            } else {
                log::debug!("telemetry: not sharing, nothing queued");
            }
            t.save(&g);
            (true, queued)
        }
    };
    if queued {
        spawn_flush(app.clone());
    }
    Ok(Recorded { counted })
}

#[tauri::command]
pub fn telemetry_set_consent(app: AppHandle, share: bool) -> Result<(), String> {
    let path = crate::settings_path(&app);
    let mut s = settings::load(&path);
    s.share_token_counts = Some(share);
    settings::save(&path, &s).map_err(|e| format!("Couldn't save settings: {e}"))?;
    if !share {
        let t = app.state::<Telemetry>();
        let mut g = t.inner.lock().unwrap();
        g.p.queue.clear();
        t.save(&g);
    }
    log::info!("telemetry: sharing turned {}", if share { "on" } else { "off" });
    if share {
        spawn_flush(app);
    }
    Ok(())
}

/// New random ID; queued events keep the old one (they were already counted under it).
#[tauri::command]
pub fn telemetry_reset_id(app: AppHandle) -> String {
    let t = app.state::<Telemetry>();
    let mut g = t.inner.lock().unwrap();
    g.p.anon_id = new_anon_id();
    t.save(&g);
    log::info!("telemetry: anonymous ID reset");
    g.p.anon_id.clone()
}

// ── Sending ──────────────────────────────────────────────────────────────────

fn spawn_flush(app: AppHandle) {
    tauri::async_runtime::spawn(async move { flush(&app).await });
}

/// Periodic retry for events that could not be sent (every 15 min at most).
pub fn spawn_retry_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio_sleep(Duration::from_secs(60)).await;
            let due = {
                let t = app.state::<Telemetry>();
                let g = t.inner.lock().unwrap();
                retry_due(g.last_attempt.map(|i| i.elapsed()), g.p.queue.len())
            };
            if due && consent(&app) == Some(true) {
                flush(&app).await;
            }
        }
    });
}

async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}

/// Endpoint; debug builds can point it at the Firebase emulator or a local mock.
fn endpoint() -> String {
    #[cfg(debug_assertions)]
    if let Ok(e) = std::env::var("ECOPROMPT_TELEMETRY_ENDPOINT") {
        return e;
    }
    ENDPOINT.to_string()
}

/// POST events in order; stops at the first one that must be retried so order and
/// "no duplicates" hold (the server also de-duplicates by eventId).
async fn post_batch(client: &reqwest::Client, url: &str, events: &[Event]) -> Vec<(String, SendResult, Option<u16>)> {
    let mut out = Vec::new();
    for ev in events {
        let status = match client.post(url).json(ev).send().await {
            Ok(r) => Some(r.status().as_u16()),
            Err(_) => None,
        };
        let res = classify(status);
        let stop = res == SendResult::Retry;
        out.push((ev.event_id.clone(), res, status));
        if stop {
            break;
        }
    }
    out
}

async fn flush(app: &AppHandle) {
    if consent(app) != Some(true) {
        return; // never make a request unless the user said yes
    }
    let t = app.state::<Telemetry>();
    let batch: Vec<Event> = {
        let mut g = t.inner.lock().unwrap();
        if g.sending || g.p.queue.is_empty() {
            return;
        }
        g.sending = true;
        g.last_attempt = Some(Instant::now());
        g.p.queue.iter().take(BATCH).cloned().collect()
    };
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = match reqwest::Client::builder().timeout(TIMEOUT).build() {
        Ok(c) => c,
        Err(e) => {
            log::warn!("telemetry: could not build HTTP client: {e}");
            t.inner.lock().unwrap().sending = false;
            return;
        }
    };
    for (id, res, status) in post_batch(&client, &endpoint(), &batch).await {
        match res {
            SendResult::Sent | SendResult::Drop => {
                let mut g = t.inner.lock().unwrap();
                g.p.queue.retain(|q| q.event_id != id);
                t.save(&g);
                log::info!("telemetry: {} (status {:?}, queue {})", if res == SendResult::Sent { "sent" } else { "dropped" }, status, g.p.queue.len());
            }
            SendResult::Retry => {
                log::info!("telemetry: send failed (status {:?}, queue {})", status, t.inner.lock().unwrap().p.queue.len());
            }
        }
    }
    t.inner.lock().unwrap().sending = false;
}

#[cfg(test)]
mod net_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn ev(n: u32) -> Event {
        let i = InsertInput { original_tokens: 100, optimized_tokens: 60, original_chars: 400, optimized_chars: 240, source: "widget".into(), outcome: "inserted".into(), dedupe_key: "k".into() };
        build_event(&i, "eco_0123456789abcdef", format!("evt_{n}"), chrono::Utc::now(), "v").unwrap()
    }

    /// Tiny HTTP server: answers each request with the next status from `codes`, records bodies.
    fn mock(codes: Vec<u16>) -> (String, std::sync::mpsc::Receiver<String>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for code in codes {
                let Ok((mut c, _)) = l.accept() else { return };
                let mut buf = vec![0u8; 8192];
                let n = c.read(&mut buf).unwrap_or(0);
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).to_string());
                let _ = write!(c, "HTTP/1.1 {code} X\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
            }
        });
        (url, rx)
    }

    fn client() -> reqwest::Client {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::builder().timeout(Duration::from_secs(3)).build().unwrap()
    }

    #[test]
    fn sends_each_event_once_and_posts_only_event_fields() {
        let (url, rx) = mock(vec![200, 200]);
        let res = tauri::async_runtime::block_on(async { post_batch(&client(), &url, &[ev(1), ev(2)]).await });
        assert_eq!(res.iter().map(|r| &r.1).collect::<Vec<_>>(), vec![&SendResult::Sent, &SendResult::Sent]);
        let first = rx.recv().unwrap();
        assert!(first.contains("\"eventId\":\"evt_1\"") && first.contains("\"action\":\"insert\""));
        assert!(!first.to_lowercase().contains("prompt"), "no prompt field may appear in the request");
    }

    #[test]
    fn server_error_keeps_the_event_and_stops_the_batch() {
        let (url, _rx) = mock(vec![503]);
        let res = tauri::async_runtime::block_on(async { post_batch(&client(), &url, &[ev(1), ev(2)]).await });
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].1, SendResult::Retry);
    }

    #[test]
    fn offline_keeps_events_then_a_later_send_delivers_them_once() {
        // Nothing is listening: connection refused = offline.
        let dead = { let l = TcpListener::bind("127.0.0.1:0").unwrap(); format!("http://{}", l.local_addr().unwrap()) };
        let evs = [ev(1), ev(2)];
        let off = tauri::async_runtime::block_on(async { post_batch(&client(), &dead, &evs).await });
        assert_eq!(off.len(), 1);
        assert_eq!(off[0].1, SendResult::Retry);
        assert_eq!(off[0].2, None);
        // Back online: the same two events (same ids) go out, each exactly once.
        let (url, rx) = mock(vec![200, 200]);
        let on = tauri::async_runtime::block_on(async { post_batch(&client(), &url, &evs).await });
        assert!(on.iter().all(|r| r.1 == SendResult::Sent));
        let ids: Vec<String> = (0..2).map(|_| rx.recv().unwrap()).collect();
        assert!(ids[0].contains("evt_1") && ids[1].contains("evt_2"));
    }

    #[test]
    fn bad_request_is_dropped_not_retried_forever() {
        let (url, _rx) = mock(vec![400]);
        let res = tauri::async_runtime::block_on(async { post_batch(&client(), &url, &[ev(1)]).await });
        assert_eq!(res[0].1, SendResult::Drop);
    }

    /// Manual: proves the real TLS stack works (GET only, no data). cargo test live_tls -- --ignored
    #[test]
    #[ignore]
    fn live_tls() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let r = tauri::async_runtime::block_on(async { client().get("https://example.com").send().await }).unwrap();
        assert!(r.status().is_success());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn input() -> InsertInput {
        InsertInput { original_tokens: 100, optimized_tokens: 60, original_chars: 400, optimized_chars: 240, source: "menubar".into(), outcome: "inserted".into(), dedupe_key: "k1".into() }
    }
    fn now() -> chrono::DateTime<chrono::Utc> { chrono::Utc.with_ymd_and_hms(2026, 12, 1, 8, 30, 5).unwrap() }

    #[test]
    fn event_has_the_agreed_counts_and_fields() {
        let e = build_event(&input(), "eco_0123456789abcdef", "evt_1_abc".into(), now(), "0.3.0-beta").unwrap();
        assert_eq!((e.tokens_saved, e.reduction_percent, e.characters_saved), (40, 40.0, 160));
        assert_eq!((e.date.as_str(), e.month.as_str()), ("2026-12-01", "2026-12"));
        assert_eq!(e.timestamp, "2026-12-01T08:30:05.000Z");
        assert_eq!((e.action.as_str(), e.insert_outcome.as_deref(), e.source.as_str()), ("insert", Some("inserted"), "menubar"));
        assert_eq!(e.optimization_mode, "balanced");
    }

    #[test]
    fn main_window_optimize_uses_labels_the_server_accepts() {
        let mut i = input();
        i.source = "app".into();
        i.outcome = "optimized".into();
        let v = serde_json::to_value(build_event(&i, "a", "e".into(), now(), "v").unwrap()).unwrap();
        assert_eq!((v["action"].as_str(), v["source"].as_str()), (Some("optimize"), Some("unknown")));
        assert!(v.get("insertOutcome").is_none(), "the server rejects insertOutcome on an optimize");
        // Labels cannot be mixed.
        i.outcome = "inserted".into();
        assert!(build_event(&i, "a", "e".into(), now(), "v").is_err());
        let mut i = input();
        i.outcome = "optimized".into();
        assert!(build_event(&i, "a", "e".into(), now(), "v").is_err());
    }

    #[test]
    fn event_carries_counter_version_2_and_old_queued_events_read_as_2() {
        let e = build_event(&input(), "eco_0123456789abcdef", "evt_1_abc".into(), now(), "0.3.0-beta").unwrap();
        assert_eq!(serde_json::to_value(&e).unwrap()["counterVersion"], 2);
        let mut v = serde_json::to_value(&e).unwrap();
        v.as_object_mut().unwrap().remove("counterVersion");
        let old: Event = serde_json::from_value(v).unwrap();
        assert_eq!(old.counter_version, 2);
    }

    #[test]
    fn serialized_event_has_exactly_the_agreed_keys_and_no_text_fields() {
        let e = build_event(&input(), "eco_0123456789abcdef", "evt_1_abc".into(), now(), "0.3.0-beta").unwrap();
        let v = serde_json::to_value(&e).unwrap();
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(|k| k.as_str()).collect();
        keys.sort();
        let mut want = vec!["userId", "eventId", "timestamp", "date", "month", "originalTokens", "optimizedTokens", "tokensSaved", "reductionPercent", "originalCharacters", "optimizedCharacters", "charactersSaved", "optimizationMode", "platform", "source", "action", "insertOutcome", "appVersion", "counterVersion"];
        want.sort();
        assert_eq!(keys, want);
        // Every value is a number or one of the short labels: nothing could carry a prompt.
        for (k, val) in v.as_object().unwrap() {
            if let Some(s) = val.as_str() { assert!(s.len() <= 40, "{k} is suspiciously long"); }
        }
    }

    #[test]
    fn rejects_bad_labels_and_out_of_range_counts() {
        let mut i = input(); i.source = "https://x".into();
        assert!(build_event(&i, "a", "e".into(), now(), "v").is_err());
        let mut i = input(); i.outcome = "pasted my password".into();
        assert!(build_event(&i, "a", "e".into(), now(), "v").is_err());
        let mut i = input(); i.original_tokens = 0;
        assert!(build_event(&i, "a", "e".into(), now(), "v").is_err());
        let mut i = input(); i.original_tokens = 1_000_000;
        assert!(build_event(&i, "a", "e".into(), now(), "v").is_err());
    }

    #[test]
    fn longer_output_than_input_saves_nothing_not_negative() {
        let mut i = input(); i.optimized_tokens = 120; i.optimized_chars = 500;
        let e = build_event(&i, "a", "e".into(), now(), "v").unwrap();
        assert_eq!((e.tokens_saved, e.reduction_percent, e.characters_saved), (0, 0.0, 0));
    }

    #[test]
    fn anon_id_has_the_extension_format() {
        let id = new_anon_id();
        assert!(id.starts_with("eco_") && id.len() == 20 && id[4..].chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(new_anon_id(), new_anon_id());
    }

    #[test]
    fn queue_drops_oldest_beyond_500() {
        let mut q = Vec::new();
        for n in 0..(QUEUE_CAP + 7) {
            let mut e = build_event(&input(), "a", format!("evt_{n}"), now(), "v").unwrap();
            e.event_id = format!("evt_{n}");
            enqueue(&mut q, e);
        }
        assert_eq!(q.len(), QUEUE_CAP);
        assert_eq!(q[0].event_id, "evt_7");
    }

    #[test]
    fn same_optimized_text_counts_once() {
        let mut seen = VecDeque::new();
        assert!(!seen_before(&mut seen, "k1"));
        assert!(seen_before(&mut seen, "k1"));
        assert!(!seen_before(&mut seen, "k2"));
        for n in 0..(SEEN_CAP + 10) { seen_before(&mut seen, &format!("x{n}")); }
        assert!(seen.len() <= SEEN_CAP);
    }

    #[test]
    fn status_codes_decide_send_drop_or_retry() {
        assert_eq!(classify(Some(200)), SendResult::Sent);
        assert_eq!(classify(Some(400)), SendResult::Drop);
        assert_eq!(classify(Some(413)), SendResult::Drop);
        assert_eq!(classify(Some(429)), SendResult::Retry);
        assert_eq!(classify(Some(503)), SendResult::Retry);
        assert_eq!(classify(None), SendResult::Retry);
    }

    #[test]
    fn retry_runs_at_most_every_15_minutes_and_only_with_queued_events() {
        assert!(!retry_due(None, 0));
        assert!(retry_due(None, 3));
        assert!(!retry_due(Some(Duration::from_secs(60)), 3));
        assert!(retry_due(Some(Duration::from_secs(15 * 60)), 3));
    }

    #[test]
    fn state_survives_restart_and_keeps_its_id() {
        let dir = std::env::temp_dir().join(format!("eco-tel-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let a = Telemetry::new(&dir);
        let id = a.inner.lock().unwrap().p.anon_id.clone();
        {
            let mut g = a.inner.lock().unwrap();
            let ev = build_event(&input(), &id, "evt_1".into(), now(), "v").unwrap();
            enqueue(&mut g.p.queue, ev);
            a.save(&g);
        }
        let b = Telemetry::new(&dir);
        let g = b.inner.lock().unwrap();
        assert_eq!(g.p.anon_id, id);
        assert_eq!(g.p.queue.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
