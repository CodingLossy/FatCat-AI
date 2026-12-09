// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

//! 浏览器面板的页面快照与点击 / 填写 / 提交(ADR 0046 第 22 节)。
//!
//! 壳用 Tauri 的 `eval_with_callback`(Windows 上是 WebView2 的 `ExecuteScript`)在面板页面里执行
//! `page_actions.js` 这段固定脚本,直接拿回返回值:不注入初始化脚本,页面看不到也调不到这个通道。
//! 参数先在这里校验(元素引用、动作、值的长度),再以 JSON 字面量拼进脚本,页面内容不会被当作代码执行。
//! 目前只在 Windows 上启用;macOS 需要在 Mac 上验证之后再打开,其他平台返回 `unsupported`。

use std::sync::mpsc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Webview};

use crate::browser::{browser_webview, ensure_app_caller};

const SCRIPT: &str = include_str!("page_actions.js");
const PLACEHOLDER: &str = "__FATCAT_REQUEST__";
/// 和核心的上限一致(`BROWSER_FILL_MAX_CHARS`)。
const FILL_MAX_CHARS: usize = 2_000;
/// 快照结果的上限:元素 800 个、文字 24,000 字符,JSON 远小于这个数;超过就是页面在捣乱。
const RESULT_MAX_BYTES: usize = 2 * 1024 * 1024;
const SCRIPT_TIMEOUT: Duration = Duration::from_secs(10);

/// 元素引用 `e1`…`e9999`(核心只会发快照里存在的,最多 800)。
fn valid_ref(target: &str) -> bool {
    let Some(digits) = target.strip_prefix('e') else {
        return false;
    };
    !digits.is_empty()
        && digits.len() <= 4
        && !digits.starts_with('0')
        && digits.bytes().all(|b| b.is_ascii_digit())
}

fn valid_snapshot_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// 校验参数并生成要执行的脚本。出错时返回稳定的错误码。
pub(crate) fn act_script(
    snapshot_id: &str,
    target: &str,
    action: &str,
    value: Option<&str>,
) -> Result<String, &'static str> {
    if !valid_snapshot_id(snapshot_id) || !valid_ref(target) {
        return Err("bad_request");
    }
    match (action, value) {
        ("click" | "submit", None) => {}
        ("fill", Some(v)) if v.chars().count() <= FILL_MAX_CHARS => {}
        _ => return Err("bad_request"),
    }
    let request = json!({
        "op": "act",
        "snapshotId": snapshot_id,
        "target": target,
        "action": action,
        "value": value,
    });
    Ok(with_request(&request))
}

pub(crate) fn snapshot_script() -> String {
    with_request(&json!({ "op": "snapshot" }))
}

/// serde_json 的输出是合法的 JS 字面量(字符串里的引号、反斜杠、换行都已转义)。
fn with_request(request: &Value) -> String {
    SCRIPT.replace(PLACEHOLDER, &request.to_string())
}

/// 在面板页面里执行脚本,等结果(回调在主线程上触发,这里在别的线程上等)。
async fn run(app: &AppHandle, script: String) -> Result<Value, String> {
    let panel = browser_webview(app)?;
    let (tx, rx) = mpsc::channel::<String>();
    panel
        .eval_with_callback(script, move |result| {
            let _ = tx.send(result);
        })
        .map_err(|_| "failed".to_string())?;
    let raw = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(SCRIPT_TIMEOUT))
        .await
        .map_err(|_| "failed".to_string())?
        .map_err(|_| "timeout".to_string())?;
    if raw.len() > RESULT_MAX_BYTES {
        return Err("too_large".into());
    }
    serde_json::from_str(&raw).map_err(|_| "failed".to_string())
}

fn script_error(result: &Value) -> Option<String> {
    let code = result.get("error")?.as_str()?;
    Some(match code {
        "stale_snapshot" | "refused" => code.to_string(),
        _ => "failed".to_string(),
    })
}

fn enabled() -> Result<(), String> {
    if cfg!(windows) {
        Ok(())
    } else {
        Err("unsupported".into())
    }
}

/// 面板当前页面的快照:可交互元素与可见文字(不含任何字段的值)。界面会按协议再校验一次。
#[tauri::command]
pub async fn browser_snapshot(app: AppHandle, webview: Webview) -> Result<Value, String> {
    ensure_app_caller(&app, &webview)?;
    enabled()?;
    let result = run(&app, snapshot_script()).await?;
    if let Some(code) = script_error(&result) {
        return Err(code);
    }
    if !result.is_object() {
        return Err("failed".into());
    }
    Ok(result)
}

/// 点击 / 填写 / 提交(核心已校验、本人已批准)。脚本先重算快照 id,不一致就不动手(`stale_snapshot`);
/// 敏感字段再拒绝一次(`refused`)。
#[tauri::command]
pub async fn browser_act(
    app: AppHandle,
    webview: Webview,
    snapshot_id: String,
    target: String,
    action: String,
    value: Option<String>,
) -> Result<(), String> {
    ensure_app_caller(&app, &webview)?;
    enabled()?;
    let script =
        act_script(&snapshot_id, &target, &action, value.as_deref()).map_err(str::to_string)?;
    let result = run(&app, script).await?;
    if let Some(code) = script_error(&result) {
        return Err(code);
    }
    if result.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(())
    } else {
        Err("failed".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_bad_references_and_ids() {
        for bad in ["", "e", "e0", "e01", "e12345", "x1", "e1;", "e1 "] {
            assert_eq!(
                act_script("abc", bad, "click", None),
                Err("bad_request"),
                "{bad}"
            );
        }
        assert_eq!(act_script("a b", "e1", "click", None), Err("bad_request"));
        assert_eq!(
            act_script(&"a".repeat(65), "e1", "click", None),
            Err("bad_request")
        );
        assert!(act_script("abc", "e800", "click", None).is_ok());
    }

    #[test]
    fn value_only_for_fill_and_bounded() {
        assert_eq!(act_script("abc", "e1", "fill", None), Err("bad_request"));
        assert_eq!(
            act_script("abc", "e1", "click", Some("x")),
            Err("bad_request")
        );
        assert_eq!(
            act_script("abc", "e1", "evaluate", None),
            Err("bad_request")
        );
        assert_eq!(
            act_script("abc", "e1", "fill", Some(&"字".repeat(FILL_MAX_CHARS + 1))),
            Err("bad_request")
        );
        assert!(act_script("abc", "e1", "fill", Some(&"字".repeat(FILL_MAX_CHARS))).is_ok());
    }

    #[test]
    fn value_is_embedded_as_a_literal() {
        let script = act_script("abc", "e1", "fill", Some("\"});alert(1);//\n</script>")).unwrap();
        assert!(!script.contains(PLACEHOLDER));
        assert!(script.contains(r#""value":"\"});alert(1);//\n</script>""#));
        assert!(snapshot_script().contains(r#"({"op":"snapshot"})"#));
    }

    #[test]
    fn script_errors_map_to_stable_codes() {
        assert_eq!(
            script_error(&json!({"error": "stale_snapshot"})).as_deref(),
            Some("stale_snapshot")
        );
        assert_eq!(
            script_error(&json!({"error": "refused"})).as_deref(),
            Some("refused")
        );
        assert_eq!(
            script_error(&json!({"error": "<b>"})).as_deref(),
            Some("failed")
        );
        assert_eq!(script_error(&json!({"ok": true})), None);
    }
}
