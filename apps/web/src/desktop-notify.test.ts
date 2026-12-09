// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import type { AgentEvent, EventEnvelope } from '@fatcat-ai/shared';
import { describe, expect, it } from 'vitest';
import {
    DESKTOP_NOTIFY_KEY,
    desktopNotifier,
    notificationFor,
    notificationsEnabled,
    setNotificationsEnabled,
    windowInBackground,
} from './desktop-notify.js';

const env = (event: AgentEvent): EventEnvelope => ({ seq: 1, at: '2026-12-09T00:00:00.000Z', sessionId: null, event });
const approval = (runId: string) =>
    env({ type: 'approval-required', runId, callId: 'c1', summary: 'Send mail to x', toolName: 'mail.send' });

describe('桌面系统通知', () => {
    it('只有等你批准、回复好了、运行失败三种;同一次运行同一种只发一次;不带模型写的摘要', () => {
        const seen = new Set<string>();
        expect(notificationFor(approval('r1'), seen)).toEqual({ kind: 'approval', detail: 'mail.send' });
        expect(notificationFor(approval('r1'), seen)).toBeNull();
        expect(notificationFor(env({ type: 'run-finished', runId: 'r1', reason: 'stop' }), seen)).toEqual({
            kind: 'finished',
        });
        expect(notificationFor(env({ type: 'run-finished', runId: 'r2', reason: 'cancelled' }), seen)).toBeNull();
        expect(
            notificationFor(
                env({
                    type: 'run-failed',
                    runId: 'r3',
                    error: { type: 'about:blank', title: 'x', status: 500, code: 'internal', requestId: 'q' },
                }),
                seen,
            ),
        ).toEqual({ kind: 'failed' });
        expect(notificationFor(env({ type: 'text-delta', runId: 'r1', delta: 'hi' }), seen)).toBeNull();
    });

    it('窗口在前台或开关关闭时不发;壳失败时不抛出', async () => {
        const sent: unknown[] = [];
        let background = false;
        let enabled = true;
        const notify = desktopNotifier({
            invoke: (command, args) => {
                sent.push([command, args]);
                return Promise.reject(new Error('failed'));
            },
            lang: () => 'zh-CN',
            enabled: () => enabled,
            background: () => background,
        });
        notify(approval('r1'));
        background = true;
        enabled = false;
        notify(approval('r2'));
        enabled = true;
        notify(approval('r3'));
        await Promise.resolve();
        expect(sent).toEqual([['desktop_notify', { kind: 'approval', detail: 'mail.send', lang: 'zh' }]]);
    });

    it('开关默认开,存在本机;前台判断看可见性与焦点', () => {
        const store = new Map<string, string>();
        const storage = {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
        };
        expect(notificationsEnabled(storage)).toBe(true);
        setNotificationsEnabled(false, storage);
        expect(store.get(DESKTOP_NOTIFY_KEY)).toBe('off');
        expect(notificationsEnabled(storage)).toBe(false);
        expect(notificationsEnabled(null)).toBe(true);
        expect(windowInBackground({ visibilityState: 'visible', hasFocus: () => true })).toBe(false);
        expect(windowInBackground({ visibilityState: 'visible', hasFocus: () => false })).toBe(true);
        expect(windowInBackground({ visibilityState: 'hidden', hasFocus: () => false })).toBe(true);
    });
});
