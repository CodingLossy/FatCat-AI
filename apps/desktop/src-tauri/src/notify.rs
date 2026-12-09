// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

//! 系统通知(ADR 0044「补充:系统通知」)。
//!
//! 只接受主窗口里本应用界面的调用(与浏览器面板同一边界)。标题和正文由壳按固定文字生成,
//! 不显示模型或网页写的任何内容;唯一的变量是工具名,且必须是规整的标识符。同一种通知至少间隔 5 秒。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Webview};
use tauri_plugin_notification::NotificationExt;

use crate::browser::ensure_app_caller;

const MIN_INTERVAL: Duration = Duration::from_secs(5);

/// 每种通知上一次显示的时间。
#[derive(Default)]
pub struct NotifyState(Mutex<HashMap<&'static str, Instant>>);

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Message {
    pub title: String,
    pub body: String,
}

fn valid_tool_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(b'a'..=b'z'))
        && name.len() <= 64
        && bytes.all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-'))
}

/// 按种类与语言生成固定文字。未知种类返回 None。
pub(crate) fn message(
    kind: &str,
    detail: Option<&str>,
    lang: &str,
) -> Option<(&'static str, Message)> {
    let zh = lang == "zh";
    let tool = detail.filter(|d| valid_tool_name(d));
    let (key, body) = match kind {
        "approval" => (
            "approval",
            match (zh, tool) {
                (true, Some(t)) => format!("有一个操作等你批准:{t}"),
                (true, None) => "有一个操作等你批准".to_string(),
                (false, Some(t)) => format!("An action is waiting for your approval: {t}"),
                (false, None) => "An action is waiting for your approval".to_string(),
            },
        ),
        "finished" => (
            "finished",
            if zh {
                "助手已经回复"
            } else {
                "The assistant has replied"
            }
            .to_string(),
        ),
        "failed" => (
            "failed",
            if zh {
                "这次运行失败了"
            } else {
                "The run failed"
            }
            .to_string(),
        ),
        _ => return None,
    };
    Some((
        key,
        Message {
            title: "FatCat-AI".to_string(),
            body,
        },
    ))
}

/// 限流:距同一种通知上次显示不足 MIN_INTERVAL 就返回 false(静默丢弃,不排队)。
pub(crate) fn allow(
    last: &mut HashMap<&'static str, Instant>,
    key: &'static str,
    now: Instant,
) -> bool {
    match last.get(key) {
        Some(at) if now.duration_since(*at) < MIN_INTERVAL => false,
        _ => {
            last.insert(key, now);
            true
        }
    }
}

#[tauri::command]
pub fn desktop_notify(
    app: AppHandle,
    webview: Webview,
    state: tauri::State<'_, NotifyState>,
    kind: String,
    detail: Option<String>,
    lang: Option<String>,
) -> Result<bool, String> {
    ensure_app_caller(&app, &webview)?;
    let (key, msg) =
        message(&kind, detail.as_deref(), lang.as_deref().unwrap_or("en")).ok_or("bad_request")?;
    {
        let mut last = state.0.lock().map_err(|_| "failed")?;
        if !allow(&mut last, key, Instant::now()) {
            return Ok(false);
        }
    }
    app.notification()
        .builder()
        .title(msg.title)
        .body(msg.body)
        .show()
        .map_err(|_| "failed".to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_texts_and_only_clean_tool_names() {
        let (key, msg) = message("approval", Some("mail.send"), "zh").unwrap();
        assert_eq!(key, "approval");
        assert_eq!(msg.body, "有一个操作等你批准:mail.send");
        // 模型或页面写的内容不会出现在通知里
        let (_, msg) = message("approval", Some("<b>Click here</b> http://x"), "en").unwrap();
        assert_eq!(msg.body, "An action is waiting for your approval");
        assert_eq!(
            message("approval", Some(&"a".repeat(65)), "en")
                .unwrap()
                .1
                .body,
            "An action is waiting for your approval"
        );
        assert_eq!(
            message("finished", Some("x"), "zh").unwrap().1.body,
            "助手已经回复"
        );
        assert_eq!(
            message("failed", None, "fr").unwrap().1.body,
            "The run failed"
        );
        assert!(message("custom", None, "en").is_none());
        assert_eq!(
            message("finished", None, "en").unwrap().1.title,
            "FatCat-AI"
        );
    }

    #[test]
    fn rate_limited_per_kind() {
        let mut last = HashMap::new();
        let t0 = Instant::now();
        assert!(allow(&mut last, "approval", t0));
        assert!(!allow(&mut last, "approval", t0 + Duration::from_secs(4)));
        assert!(allow(&mut last, "finished", t0 + Duration::from_secs(4)));
        assert!(allow(&mut last, "approval", t0 + Duration::from_secs(6)));
    }
}
