// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { describe, expect, it } from 'vitest';
import {
    BrowserController,
    boundsOf,
    errorCode,
    failureFor,
    INITIAL_PANEL,
    parseBrowserEvent,
    reasonKey,
    reduceBrowserEvent,
    shellInvoke,
} from './browser-panel.js';

describe('壳发来的页面事件', () => {
    it('只接受已知的形状,detail 里的其他东西一律丢弃;过长的字段整条丢弃', () => {
        expect(parseBrowserEvent({ type: 'loaded', url: 'https://a.example/' })).toEqual({
            type: 'loaded',
            url: 'https://a.example/',
        });
        expect(parseBrowserEvent({ type: 'blocked', what: 'popup', origin: 'https://x.example', evil: '<b>' })).toEqual(
            { type: 'blocked', what: 'popup', origin: 'https://x.example' },
        );
        expect(parseBrowserEvent({ type: 'loaded', url: 5 })).toBeNull();
        expect(parseBrowserEvent({ type: 'loaded', url: 'x'.repeat(3000) })).toBeNull();
        expect(parseBrowserEvent({ type: 'blocked', what: 'camera' })).toBeNull();
        expect(parseBrowserEvent({ type: 'something-else' })).toBeNull();
        expect(parseBrowserEvent('loaded')).toBeNull();
    });

    it('导航清除上一次的拦截提示;拦截只记下来源与原因', () => {
        let state = reduceBrowserEvent(INITIAL_PANEL, {
            type: 'blocked',
            what: 'navigation',
            reason: 'ip_literal',
            origin: 'https://127.0.0.1',
        });
        expect(state.blocked).toEqual({ what: 'navigation', reason: 'ip_literal', origin: 'https://127.0.0.1' });
        state = reduceBrowserEvent(state, { type: 'navigating', url: 'https://a.example/' });
        expect(state).toMatchObject({ url: 'https://a.example/', loading: true, blocked: null });
        expect(reduceBrowserEvent(state, { type: 'loaded', url: 'https://a.example/' }).loading).toBe(false);
    });
});

describe('位置与错误码', () => {
    it('矩形取整且至少 1×1;壳的错误码映射成核心的失败码,没见过的归为 failed', () => {
        expect(boundsOf({ left: 10.4, top: 20.6, width: 300.2, height: 0 })).toEqual({
            x: 10,
            y: 21,
            width: 300,
            height: 1,
        });
        expect(errorCode('ip_literal')).toBe('ip_literal');
        expect(errorCode(new Error('weird'))).toBe('failed');
        expect(failureFor('internal_host')).toBe('blocked');
        expect(failureFor('unsupported')).toBe('unsupported');
        expect(failureFor('failed')).toBe('failed');
        expect(reasonKey('ip_literal')).toBe('wb.browser.reason.ip_literal');
        expect(reasonKey('constructor')).toBe('wb.browser.reason.unknown');
        expect(reasonKey(undefined)).toBe('wb.browser.reason.unknown');
    });

    it('只有壳注入了 invoke 才算桌面壳', () => {
        expect(shellInvoke({})).toBeNull();
        expect(shellInvoke({ __TAURI_INTERNALS__: {} })).toBeNull();
        const calls: string[] = [];
        const invoke = shellInvoke({
            __TAURI_INTERNALS__: { invoke: (c: string) => Promise.resolve(void calls.push(c)) },
        });
        void invoke?.('browser_close');
        expect(calls).toEqual(['browser_close']);
    });
});

describe('服务器请求的截图', () => {
    const view = () => ({ x: 1, y: 2, width: 300, height: 200 });

    // 等「加载完成」的测试用长超时:「加载完成」5 ms 后才发,CI 忙的时候 30 ms 的超时会先到(#162 的 CI 上出现过)
    const RELAXED = { loadTimeoutMs: 5000, viewTimeoutMs: 5000 };
    function setup(
        handlers: Record<string, (args?: Record<string, unknown>) => unknown>,
        timeouts = { loadTimeoutMs: 30, viewTimeoutMs: 30 },
    ) {
        const calls: string[] = [];
        const controller = new BrowserController((command, args) => {
            calls.push(command);
            const handler = handlers[command];
            if (!handler) return Promise.resolve(undefined);
            try {
                return Promise.resolve(handler(args));
            } catch (error) {
                return Promise.reject(error);
            }
        }, timeouts);
        return { controller, calls };
    }

    it('面板挂着时:导航、等加载完成、截图,结果按核心的格式返回', async () => {
        const { controller, calls } = setup(
            {
                browser_open: () => 'https://a.example/',
                browser_screenshot: () => ({ mimeType: 'image/jpeg', width: 300, height: 200, data: '/9j/AAAA' }),
            },
            RELAXED,
        );
        controller.attachView(view);
        const pending = controller.screenshot('https://a.example/');
        setTimeout(() => controller.handleEvent({ type: 'loaded', url: 'https://a.example/' }), 5);
        await expect(pending).resolves.toEqual({
            ok: true,
            mimeType: 'image/jpeg',
            width: 300,
            height: 200,
            data: '/9j/AAAA',
        });
        expect(calls).toContain('browser_open');
        expect(calls).toContain('browser_screenshot');
        expect(controller.getState()).toMatchObject({ open: true, url: 'https://a.example/' });
    });

    it('壳拒绝地址、不支持截图、页面一直没加载完,都变成稳定的失败码而不是抛出', async () => {
        const blocked = setup({
            browser_open: () => {
                throw 'ip_literal';
            },
        });
        blocked.controller.attachView(view);
        await expect(blocked.controller.screenshot('https://127.0.0.1/')).resolves.toEqual({
            ok: false,
            code: 'blocked',
        });
        expect(blocked.controller.getState().error).toBe('ip_literal');

        const unsupported = setup(
            {
                browser_open: () => 'https://a.example/',
                browser_screenshot: () => {
                    throw 'unsupported';
                },
            },
            RELAXED,
        );
        unsupported.controller.attachView(view);
        const pending = unsupported.controller.screenshot('https://a.example/');
        setTimeout(() => unsupported.controller.handleEvent({ type: 'loaded', url: 'https://a.example/' }), 5);
        await expect(pending).resolves.toEqual({ ok: false, code: 'unsupported' });

        const slow = setup({ browser_open: () => 'https://a.example/' });
        slow.controller.attachView(view);
        await expect(slow.controller.screenshot('https://a.example/')).resolves.toEqual({
            ok: false,
            code: 'timeout',
        });
    });

    it('面板没有显示时先请求界面切到浏览器;一直没显示就以超时失败', async () => {
        const { controller } = setup({});
        let asked = 0;
        controller.onRequestPanel(() => {
            asked += 1;
        });
        await expect(controller.screenshot('https://a.example/')).resolves.toEqual({ ok: false, code: 'timeout' });
        expect(asked).toBe(1);
    });
});

describe('服务器请求的页面快照与动作(ADR 0046 第 22 节)', () => {
    const view = () => ({ x: 0, y: 0, width: 300, height: 200 });
    const snap = {
        snapshotId: 'abc123',
        url: 'https://a.example/form',
        title: 'Form',
        elements: [{ ref: 'e1', role: 'button', name: 'Send', sensitive: false, offscreen: false, submits: true }],
        text: 'hello',
        truncated: false,
    };
    function setup(handlers: Record<string, (args?: Record<string, unknown>) => unknown>) {
        const calls: Array<[string, Record<string, unknown> | undefined]> = [];
        const controller = new BrowserController(
            (command, args) => {
                calls.push([command, args]);
                const handler = handlers[command];
                try {
                    return Promise.resolve(handler ? handler(args) : undefined);
                } catch (error) {
                    return Promise.reject(error);
                }
            },
            { loadTimeoutMs: 5000, viewTimeoutMs: 5000 },
        );
        controller.attachView(view);
        return { controller, calls };
    }

    it('快照:先导航到地址并等加载完成;壳的回答按协议校验,不合格的算失败', async () => {
        const answers: unknown[] = [snap, { ...snap, elements: [{ ref: 'x1' }] }];
        const { controller, calls } = setup({
            browser_open: () => 'https://a.example/form',
            browser_snapshot: () => answers.shift(),
        });
        const pending = controller.snapshot('https://a.example/form');
        setTimeout(() => controller.handleEvent({ type: 'loaded', url: 'https://a.example/form' }), 5);
        await expect(pending).resolves.toEqual({ ok: true, snapshot: snap });
        // 已经在这一页:不再导航
        await expect(controller.snapshot('https://a.example/form#top')).resolves.toEqual({ ok: false, code: 'failed' });
        expect(calls.filter(([c]) => c === 'browser_open')).toHaveLength(1);
    });

    it('动作:面板不在快照时的地址就不动手;执行期间显示提示条;壳的拒绝变成稳定的失败码', async () => {
        const acting: boolean[] = [];
        const results: Array<() => unknown> = [
            () => undefined,
            () => {
                throw 'stale_snapshot';
            },
            () => {
                throw 'refused';
            },
        ];
        const { controller, calls } = setup({
            browser_open: () => 'https://a.example/form',
            browser_act: () => {
                acting.push(controller.getState().acting);
                return results.shift()!();
            },
        });
        const request = { url: 'https://a.example/form', snapshotId: 'abc123', ref: 'e1', action: 'click' } as const;
        await expect(controller.act(request)).resolves.toEqual({ ok: false, code: 'stale_snapshot' });
        expect(calls).toHaveLength(0);

        const opened = controller.go('https://a.example/form');
        await opened;
        controller.handleEvent({ type: 'loaded', url: 'https://a.example/form' });
        await expect(controller.act({ ...request, action: 'fill', ref: 'e2', value: 'hi' })).resolves.toEqual({
            ok: true,
            acted: true,
            url: 'https://a.example/form',
        });
        expect(calls.find(([c]) => c === 'browser_act')?.[1]).toEqual({
            snapshotId: 'abc123',
            target: 'e2',
            action: 'fill',
            value: 'hi',
        });
        await expect(controller.act(request)).resolves.toEqual({ ok: false, code: 'stale_snapshot' });
        await expect(controller.act(request)).resolves.toEqual({ ok: false, code: 'refused' });
        expect(acting).toEqual([true, true, true]);
        expect(controller.getState().acting).toBe(false);
        // 换了页面之后旧快照的动作不执行
        controller.handleEvent({ type: 'navigating', url: 'https://b.example/' });
        await expect(controller.act(request)).resolves.toEqual({ ok: false, code: 'stale_snapshot' });
        expect(calls.filter(([c]) => c === 'browser_act')).toHaveLength(3);
    });
});
