// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 桌面版的系统通知(ADR 0044「补充:系统通知」):窗口不在前台时,把「等你批准」「回复好了」「运行失败」
// 交给壳显示。通知文字由壳生成,这里只传种类、工具名和界面语言。纯逻辑 + 一个本机开关,测试里注入依赖。
import type { EventEnvelope } from '@fatcat-ai/shared';
import type { Invoke } from './browser-panel.js';

export type NotifyKind = 'approval' | 'finished' | 'failed';

export interface NotifyRequest {
    kind: NotifyKind;
    detail?: string;
}

export const DESKTOP_NOTIFY_KEY = 'fatcat.desktopNotifications';

/** 本机开关,默认开;localStorage 不可用时也按开处理。 */
export function notificationsEnabled(storage: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
    try {
        return storage?.getItem(DESKTOP_NOTIFY_KEY) !== 'off';
    } catch {
        return true;
    }
}

export function setNotificationsEnabled(on: boolean, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
    try {
        storage?.setItem(DESKTOP_NOTIFY_KEY, on ? 'on' : 'off');
    } catch {
        // 存不下就只在这次会话里生效
    }
}

function safeStorage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** 窗口在前台时不打扰:用户正看着应用。 */
export function windowInBackground(doc: Pick<Document, 'visibilityState' | 'hasFocus'> = document): boolean {
    return doc.visibilityState !== 'visible' || !doc.hasFocus();
}

/** 事件 → 通知;同一次运行同一种通知只发一次(seen 记录 `种类:runId`)。 */
export function notificationFor(envelope: EventEnvelope, seen: Set<string>): NotifyRequest | null {
    const event = envelope.event;
    let request: NotifyRequest;
    if (event.type === 'approval-required') {
        request = { kind: 'approval', ...(event.toolName ? { detail: event.toolName } : {}) };
    } else if (event.type === 'run-finished' && event.reason === 'stop') {
        request = { kind: 'finished' };
    } else if (event.type === 'run-failed') {
        request = { kind: 'failed' };
    } else {
        return null;
    }
    const key = `${request.kind}:${event.runId}`;
    if (seen.has(key)) return null;
    seen.add(key);
    if (seen.size > 500) seen.delete(seen.values().next().value!);
    return request;
}

export interface DesktopNotifierDeps {
    invoke: Invoke;
    lang: () => string;
    enabled?: () => boolean;
    background?: () => boolean;
}

/** 返回给事件连接用的回调。壳拒绝或失败时静默忽略:通知只是提醒,应用里仍然能看到一切。 */
export function desktopNotifier(deps: DesktopNotifierDeps): (envelope: EventEnvelope) => void {
    const seen = new Set<string>();
    const enabled = deps.enabled ?? (() => notificationsEnabled());
    const background = deps.background ?? (() => windowInBackground());
    return (envelope) => {
        const request = notificationFor(envelope, seen);
        if (!request || !enabled() || !background()) return;
        const lang = deps.lang().startsWith('zh') ? 'zh' : 'en';
        void deps.invoke('desktop_notify', { ...request, lang }).catch(() => undefined);
    };
}
