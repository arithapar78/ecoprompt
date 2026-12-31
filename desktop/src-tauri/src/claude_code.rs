//! Where the last 7 days of Claude Code tokens went. Runs only when the user clicks Show.
//! Reads the chat files Claude Code keeps on this computer. Only token counts, model names and
//! times are used: no chat text is kept, logged or returned, and nothing is saved or sent.
//! Same counting and the same price file as `claude-plugin/scripts/usage.mjs`.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use tauri::Manager;

const PRICES: &str = include_str!("../../../claude-plugin/prices.json");
const WEEK: Duration = Duration::from_secs(7 * 24 * 3600);

/// Dollars per million tokens: new input, 5-minute write, 1-hour write, cache read, output.
type Price = [f64; 5];

#[derive(Deserialize)]
struct Prices {
    models: HashMap<String, Price>,
    over_100k_prompt: HashMap<String, Price>,
}

impl Prices {
    /// Exact model, or the model plus a date or a [1m] tag. Unknown models get no price.
    fn get(&self, model: &str, context: u64) -> Option<&Price> {
        let mut id = model.split('[').next().unwrap_or(model);
        if let Some((name, date)) = id.rsplit_once('-')
            && date.len() == 8
            && date.bytes().all(|b| b.is_ascii_digit())
        {
            id = name;
        }
        let long = (context > 100_000).then(|| self.over_100k_prompt.get(id)).flatten();
        long.or_else(|| self.models.get(id))
    }
}

// Only these fields are ever taken out of a line; serde skips the rest.
#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: String,
    timestamp: Option<String>,
    message: Option<Message>,
}
#[derive(Deserialize)]
struct Message {
    id: Option<String>,
    model: Option<String>,
    usage: Option<Usage>,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Usage {
    input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_creation: Option<Written>,
    speed: Option<String>,
}
#[derive(Deserialize, Default)]
#[serde(default)]
struct Written {
    ephemeral_1h_input_tokens: Option<u64>,
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Week {
    steps: u64,
    tokens: u64,
    reread: f64,
    fresh: f64,
    answers: f64,
    unpriced: u64,
    fast: u64,
}

fn jsonl_under(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(items) = std::fs::read_dir(dir) else { return };
    for item in items.flatten() {
        // file_type() does not follow links, so a link cannot send us in circles.
        match item.file_type() {
            Ok(t) if t.is_dir() => jsonl_under(&item.path(), out),
            Ok(t) if t.is_file() && item.path().extension().is_some_and(|e| e == "jsonl") => out.push(item.path()),
            _ => {}
        }
    }
}

/// None when there is no Claude Code folder.
fn week(projects: &Path, now: SystemTime) -> Option<Week> {
    if !projects.is_dir() {
        return None;
    }
    let since = now - WEEK;
    let since_utc = chrono::DateTime::<chrono::Utc>::from(since);
    let mut files = Vec::new();
    jsonl_under(projects, &mut files);

    // One answer is saved as several lines with the same id. The last has the final counts.
    let mut steps: HashMap<String, (String, Usage)> = HashMap::new();
    for path in files {
        let recent = path.metadata().and_then(|m| m.modified()).is_ok_and(|t| t >= since);
        let Some(file) = recent.then(|| File::open(&path).ok()).flatten() else { continue };
        let mut reader = BufReader::new(file);
        let mut raw = Vec::new();
        while { raw.clear(); reader.read_until(b'\n', &mut raw).is_ok_and(|n| n > 0) } {
            let Ok(line) = serde_json::from_slice::<Line>(&raw) else { continue };
            let in_time = line.timestamp.as_deref()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .is_some_and(|t| t >= since_utc);
            if line.kind != "assistant" || !in_time { continue }
            if let Some(Message { id: Some(id), model: Some(model), usage: Some(usage) }) = line.message
                && model != "<synthetic>"
            {
                steps.insert(id, (model, usage));
            }
        }
    }

    let prices: Prices = serde_json::from_str(PRICES).expect("prices.json is checked by a test");
    let mut w = Week::default();
    for (model, u) in steps.into_values() {
        let input = u.input_tokens.unwrap_or(0);
        let written = u.cache_creation_input_tokens.unwrap_or(0);
        let hour = u.cache_creation.and_then(|c| c.ephemeral_1h_input_tokens).unwrap_or(0).min(written);
        let read = u.cache_read_input_tokens.unwrap_or(0);
        let output = u.output_tokens.unwrap_or(0);
        let context = input + written + read;
        w.steps += 1;
        w.tokens += context + output;
        let Some(p) = prices.get(&model, context) else {
            w.unpriced += 1;
            continue;
        };
        if u.speed.as_deref() == Some("fast") {
            w.fast += 1;
        }
        w.reread += read as f64 * p[3] / 1e6;
        w.fresh += (input as f64 * p[0] + (written - hour) as f64 * p[1] + hour as f64 * p[2]) / 1e6;
        w.answers += output as f64 * p[4] / 1e6;
    }
    Some(w)
}

#[tauri::command(async)]
pub fn claude_code_week(app: tauri::AppHandle) -> Result<Option<Week>, String> {
    let base = match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(d) => PathBuf::from(d),
        None => app.path().home_dir().map_err(|_| "no home folder".to_string())?.join(".claude"),
    };
    Ok(week(&base.join("projects"), SystemTime::now()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(id: &str, model: &str, time: &str, read: u64, out: u64, written: u64, hour: u64) -> String {
        format!(r#"{{"type":"assistant","timestamp":"{time}","message":{{"id":"{id}","model":"{model}","content":[{{"type":"text","text":"SECRET"}}],"usage":{{"input_tokens":0,"cache_read_input_tokens":{read},"output_tokens":{out},"cache_creation_input_tokens":{written},"cache_creation":{{"ephemeral_1h_input_tokens":{hour}}}}}}}}}"#)
    }

    #[test]
    fn adds_up_the_week_like_the_plugin_does() {
        let dir = std::env::temp_dir().join(format!("eco-cc-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("p/s/subagents")).unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        std::fs::write(dir.join("p/a.jsonl"), [
            line("m1", "claude-opus-5-6", &now, 1_000_000, 1, 0, 0),
            line("m1", "claude-opus-5-6", &now, 1_000_000, 100_000, 200_000, 100_000),
            line("old", "claude-opus-5-6", "2020-01-01T00:00:00Z", 1_000_000, 0, 0, 0),
            line("new-model", "claude-opus-9", &now, 5, 0, 0, 0),
            "{broken".into(),
        ].join("\n")).unwrap();
        std::fs::write(dir.join("p/s/subagents/b.jsonl"), line("m2", "claude-haiku-4-5-20251001", &now, 1_000_000, 0, 0, 0)).unwrap();
        let w = week(&dir, SystemTime::now()).unwrap();
        assert_eq!((w.steps, w.unpriced, w.fast), (3, 1, 0));
        assert!((w.reread - 0.3).abs() < 1e-9 && (w.fresh - 1.3).abs() < 1e-9 && (w.answers - 2.0).abs() < 1e-9, "{w:?}");
        assert!(!serde_json::to_string(&w).unwrap().contains("SECRET"));
        assert_eq!(week(&dir.join("nope"), SystemTime::now()), None);
    }

    #[test]
    fn long_haiku_prompts_cost_more_and_tags_are_ignored() {
        let p: Prices = serde_json::from_str(PRICES).unwrap();
        assert_eq!(p.get("claude-haiku-5-5", 100_001).unwrap()[0], 0.5);
        assert_eq!(p.get("claude-haiku-5-5", 100_000).unwrap()[0], 0.1);
        assert_eq!(p.get("claude-opus-5-6[1m]", 0), p.get("claude-opus-5-6", 0));
    }
}
