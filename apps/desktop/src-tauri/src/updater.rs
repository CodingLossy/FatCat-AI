// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

//! 自动更新(ADR 0044 第 7 节与「补充:自动更新」)。
//!
//! - 只访问 GitHub Releases 上的 `latest.json`;更新包必须带业主本机私钥的签名,公钥写在 `tauri.conf.json`,
//!   签名不对的包不会安装(由 updater 插件用 minisign 校验)。
//! - 启动 30 秒后检查一次(托盘可关闭「自动检查更新」),托盘里也能手动「检查更新」。
//! - 发现新版本只弹窗询问,用户同意才下载安装;安装前先正常停掉核心服务,数据目录不动。
//! - 开关存在应用配置目录的 `updates.json`(只有 `{"autoCheck": bool}`),默认开。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

const PREFS_FILE: &str = "updates.json";
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(30);

/// 同一时间只做一次检查 / 安装。
static BUSY: AtomicBool = AtomicBool::new(false);

pub(crate) struct UpdateTexts {
    pub menu_check: &'static str,
    pub menu_auto: &'static str,
    pub available: &'static str,
    pub install: &'static str,
    pub later: &'static str,
    pub up_to_date: &'static str,
    pub failed: &'static str,
    pub installed: &'static str,
}

pub(crate) const UPDATE_TEXTS_ZH: UpdateTexts = UpdateTexts {
    menu_check: "检查更新",
    menu_auto: "自动检查更新",
    available: "发现新版本 {new}(当前 {current})。现在下载并安装吗?安装时 FatCat-AI 会先关闭,数据不受影响。",
    install: "安装",
    later: "以后再说",
    up_to_date: "已经是最新版本({current})。",
    failed: "检查或安装更新失败,请稍后再试,或到 GitHub Releases 手动下载。",
    installed: "更新已安装,FatCat-AI 将重新启动。",
};

pub(crate) const UPDATE_TEXTS_EN: UpdateTexts = UpdateTexts {
    menu_check: "Check for updates",
    menu_auto: "Check for updates automatically",
    available: "FatCat-AI {new} is available (you have {current}). Download and install it now? FatCat-AI closes while it installs; your data is not touched.",
    install: "Install",
    later: "Later",
    up_to_date: "You have the latest version ({current}).",
    failed: "Checking for or installing the update failed. Try again later, or download it from GitHub Releases.",
    installed: "The update is installed. FatCat-AI will restart.",
};

fn prefs_path(dir: &Path) -> PathBuf {
    dir.join(PREFS_FILE)
}

/// 读开关:文件不存在或内容不对都按默认开处理。
pub(crate) fn read_auto_check(dir: &Path) -> bool {
    std::fs::read_to_string(prefs_path(dir))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| v.get("autoCheck").and_then(serde_json::Value::as_bool))
        .unwrap_or(true)
}

pub(crate) fn write_auto_check(dir: &Path, on: bool) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    std::fs::write(
        prefs_path(dir),
        serde_json::json!({ "autoCheck": on }).to_string(),
    )
}

pub(crate) fn auto_check_enabled(app: &AppHandle) -> bool {
    app.path()
        .app_config_dir()
        .map(|dir| read_auto_check(&dir))
        .unwrap_or(true)
}

/// 托盘里切换「自动检查更新」,返回新的值。
pub(crate) fn toggle_auto_check(app: &AppHandle) -> bool {
    let next = !auto_check_enabled(app);
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = write_auto_check(&dir, next);
    }
    next
}

fn fill(template: &str, current: &str, new: &str) -> String {
    template.replace("{current}", current).replace("{new}", new)
}

/// 启动后延迟检查一次(开关关闭时什么也不做,也不联网)。
pub(crate) fn schedule_startup_check(
    app: &AppHandle,
    texts: &'static UpdateTexts,
    stop_core: fn(&AppHandle),
) {
    if !auto_check_enabled(app) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep(FIRST_CHECK_DELAY).await;
        if auto_check_enabled(&app) {
            run(app, texts, stop_core, false).await;
        }
    });
}

/// 托盘「检查更新」:即使开关关闭也检查,并且「已是最新」「失败」都告诉用户。
pub(crate) fn check_now(app: &AppHandle, texts: &'static UpdateTexts, stop_core: fn(&AppHandle)) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { run(app, texts, stop_core, true).await });
}

async fn tokio_sleep(duration: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(duration)).await;
}

async fn run(app: AppHandle, texts: &'static UpdateTexts, stop_core: fn(&AppHandle), manual: bool) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let result = check_and_install(&app, texts, stop_core, manual).await;
    BUSY.store(false, Ordering::SeqCst);
    // 自动检查失败(比如离线)不打扰用户;手动检查才提示
    if result.is_err() && manual {
        message(&app, texts.failed, MessageDialogKind::Error);
    }
}

async fn check_and_install(
    app: &AppHandle,
    texts: &'static UpdateTexts,
    stop_core: fn(&AppHandle),
    manual: bool,
) -> Result<(), ()> {
    let current = app.package_info().version.to_string();
    let stopper = app.clone();
    let updater = app
        .updater_builder()
        // Windows 上安装器启动后进程直接退出:先正常停掉核心服务,避免文件被占用和数据库没关好
        .on_before_exit(move || stop_core(&stopper))
        .build()
        .map_err(|_| ())?;
    let Some(update) = updater.check().await.map_err(|_| ())? else {
        if manual {
            message(
                app,
                &fill(texts.up_to_date, &current, ""),
                MessageDialogKind::Info,
            );
        }
        return Ok(());
    };
    let question = fill(texts.available, &current, &update.version);
    if !ask(app, texts, &question).await {
        return Ok(());
    }
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| ())?;
    // macOS / Linux:安装完需要重启才用上新版本
    message(app, texts.installed, MessageDialogKind::Info);
    stop_core(app);
    app.restart();
}

fn message(app: &AppHandle, text: &str, kind: MessageDialogKind) {
    app.dialog()
        .message(text)
        .title("FatCat-AI")
        .kind(kind)
        .show(|_| {});
}

async fn ask(app: &AppHandle, texts: &'static UpdateTexts, question: &str) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .message(question)
        .title("FatCat-AI")
        .buttons(MessageDialogButtons::OkCancelCustom(
            texts.install.to_string(),
            texts.later.to_string(),
        ))
        .show(move |yes| {
            let _ = tx.send(yes);
        });
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(false))
        .await
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_check_defaults_on_and_persists() {
        let dir = std::env::temp_dir().join(format!("fatcat-updates-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read_auto_check(&dir));
        write_auto_check(&dir, false).unwrap();
        assert!(!read_auto_check(&dir));
        write_auto_check(&dir, true).unwrap();
        assert!(read_auto_check(&dir));
        std::fs::write(prefs_path(&dir), "not json").unwrap();
        assert!(read_auto_check(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn texts_fill_versions() {
        let zh = fill(UPDATE_TEXTS_ZH.available, "1.0.0", "1.1.0");
        assert!(zh.contains("1.1.0") && zh.contains("1.0.0") && !zh.contains('{'));
        assert_eq!(
            fill(UPDATE_TEXTS_EN.up_to_date, "1.0.0", ""),
            "You have the latest version (1.0.0)."
        );
    }
}
