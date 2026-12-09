// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

type Handler = (event: unknown) => void;

const ORIGIN = 'https://app.test';

interface RunInit {
    method?: string;
    mode?: string;
    cacheControl?: string;
    contentType?: string;
    body?: string;
    offline?: boolean;
    /** 页面立即读走原响应的 body(而不是 clone)。 */
    consume?: boolean;
}

/** 在带假 self / caches 的沙箱里加载 public/sw.js,返回 fetch 处理器与缓存内容。 */
function load() {
    const handlers: Record<string, Handler> = {};
    const store = new Map<string, Response>();
    const href = (req: { url: string } | string) => new URL(typeof req === 'string' ? req : req.url, ORIGIN).href;
    const caches = {
        open: async () => ({
            put: async (req: { url: string }, res: Response) => void store.set(href(req), res),
            addAll: async () => undefined,
        }),
        match: async (req: { url: string } | string) => store.get(href(req)),
        keys: async () => [],
        delete: async () => true,
    };
    const shown: Array<{ title: string; options: { body: string; tag: string; data: { url: string } } }> = [];
    const opened: string[] = [];
    const self = {
        registration: {
            showNotification: async (title: string, options: (typeof shown)[number]['options']) =>
                void shown.push({ title, options }),
        },
        location: { origin: ORIGIN },
        addEventListener: (name: string, fn: Handler) => void (handlers[name] = fn),
        skipWaiting: async () => undefined,
        clients: {
            claim: async () => undefined,
            matchAll: async () => [],
            openWindow: async (url: string) => void opened.push(url),
        },
    };
    // 真实 service worker 里 new Request('/') 以自身地址为基准;Node 里需要补上。
    class SwRequest extends Request {
        constructor(input: string | Request, init?: RequestInit) {
            super(typeof input === 'string' ? new URL(input, ORIGIN).href : input, init);
        }
    }
    const sandbox = { self, caches, URL, Request: SwRequest, Response, fetch: async () => new Response('x') };
    vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), sandbox);
    const run = async (path: string, init: RunInit = {}) => {
        let responded: Promise<Response> | null = null;
        const request = { url: `${ORIGIN}${path}`, method: init.method ?? 'GET', mode: init.mode ?? 'cors' };
        sandbox.fetch = async () => {
            if (init.offline) throw new TypeError('offline');
            return new Response(init.body ?? 'body', {
                headers: { 'Cache-Control': init.cacheControl ?? '', 'Content-Type': init.contentType ?? '' },
            });
        };
        const pending: Promise<unknown>[] = [];
        handlers['fetch']?.({
            request,
            respondWith: (p: Promise<Response>) => (responded = p),
            waitUntil: (p: Promise<unknown>) => pending.push(p),
        });
        const response = responded ? await (responded as Promise<Response>) : null;
        // 页面马上读 body(不是 clone):缓存写入必须在此之前就已经 clone 好
        const text = response ? (init.consume ? await response.text() : await response.clone().text()) : null;
        await Promise.all(pending);
        await new Promise((r) => setTimeout(r, 0));
        return { intercepted: responded !== null, text };
    };
    const cachedText = async (path: string) => (await store.get(`${ORIGIN}${path}`)?.clone().text()) ?? null;
    /** 触发一个事件并等它的 waitUntil 完成。 */
    const fire = async (name: string, event: Record<string, unknown>) => {
        const pending: Promise<unknown>[] = [];
        handlers[name]?.({ ...event, waitUntil: (p: Promise<unknown>) => pending.push(p) });
        await Promise.all(pending);
    };
    const push = (data: unknown) =>
        fire('push', {
            data: {
                json: () => {
                    if (typeof data === 'string') return JSON.parse(data) as unknown;
                    return data;
                },
            },
        });
    const click = (url: unknown) =>
        fire('notificationclick', { notification: { close: () => undefined, data: { url } } });
    return { run, store, cachedText, push, click, shown, opened };
}

describe('service worker', () => {
    it('页面先读走 body 也能缓存应用壳与静态资源(clone 必须在 await 之前)', async () => {
        const { run, cachedText } = load();
        await run('/assets/app-abc12345.js', { contentType: 'text/javascript', body: 'js', consume: true });
        await run('/', { mode: 'navigate', contentType: 'text/html', body: 'shell', consume: true });
        expect(await cachedText('/assets/app-abc12345.js')).toBe('js');
        expect(await cachedText('/')).toBe('shell');
    });

    it('不拦截也不缓存 /api 与非 GET 请求', async () => {
        const { run, store } = load();
        expect((await run('/api/v1/sessions')).intercepted).toBe(false);
        expect((await run('/assets/a.js', { method: 'POST' })).intercepted).toBe(false);
        expect(store.size).toBe(0);
    });

    it('缓存 /assets 静态资源,但跳过声明 no-store 的响应', async () => {
        const { run, store } = load();
        expect((await run('/assets/a.js')).intercepted).toBe(true);
        expect(store.has(`${ORIGIN}/assets/a.js`)).toBe(true);
        await run('/assets/secret.js', { cacheControl: 'no-store' });
        expect(store.has(`${ORIGIN}/assets/secret.js`)).toBe(false);
    });

    it('只有 HTML 导航才更新应用壳:直接打开 /offline.html 或图标不会覆盖 `/`', async () => {
        const { run, cachedText } = load();
        const html = { mode: 'navigate', contentType: 'text/html' };
        await run('/sessions/abc', { ...html, body: '<index>' });
        expect(await cachedText('/')).toBe('<index>');
        await run('/offline.html', { ...html, body: '<offline>' });
        await run('/icons/icon-192.png', { mode: 'navigate', contentType: 'image/png', body: 'png' });
        expect(await cachedText('/')).toBe('<index>');
        // 离线时回退到缓存的应用壳
        expect((await run('/anything', { ...html, offline: true })).text).toBe('<index>');
    });

    it('manifest 与图标网络优先:在线拿最新内容,离线用上次缓存', async () => {
        const { run, cachedText } = load();
        await run('/manifest.webmanifest', { body: 'v1' });
        expect((await run('/manifest.webmanifest', { body: 'v2' })).text).toBe('v2');
        expect(await cachedText('/manifest.webmanifest')).toBe('v2');
        expect((await run('/manifest.webmanifest', { offline: true })).text).toBe('v2');
    });

    it('推送通知只显示通用文字,点开只去本站路径', async () => {
        const { push, click, shown, opened } = load();
        await push({ kind: 'approval', title: 'FatCat-AI', body: '有一条操作等你审批', url: '/s/abc' });
        expect(shown[0]).toMatchObject({
            title: 'FatCat-AI',
            options: { body: '有一条操作等你审批', tag: 'approval', data: { url: '/s/abc' } },
        });
        // 不是 JSON 或 url 指向别的网站:回退到首页
        await push('not json');
        expect(shown[1]?.options.data.url).toBe('/');
        await push({ kind: 'x', title: 't', body: 'b', url: '//evil.example/x' });
        expect(shown[2]?.options).toMatchObject({ tag: 'fatcat', data: { url: '/' } });
        await click('/s/abc');
        await click('https://evil.example/');
        await click('/\\evil.example');
        expect(opened).toEqual([`${ORIGIN}/s/abc`, `${ORIGIN}/`, `${ORIGIN}/`]);
    });
});
