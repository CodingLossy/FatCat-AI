// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Telegram 适配器(ADR 0059 第 3 节):本机假的 Bot API 与转发代理,不连真实 Telegram。
import type { ChannelState } from '@fatcat-ai/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
    createTelegramRequest,
    supportsAgentProxy,
    TelegramAdapter,
    telegramToInbound,
    verifyTelegramToken,
    type TelegramAdapterOptions,
} from './telegram.js';
import { FakeForwardProxy, FakeTelegramPlatform, type FakeTelegramOptions } from './telegram-fake.js';
import type { ChannelContext, ChannelErrorReport, InboundMessage } from './types.js';

interface Harness {
    platform: FakeTelegramPlatform;
    adapter: TelegramAdapter;
    received: InboundMessage[];
    states: { state: ChannelState; error?: ChannelErrorReport }[];
    protectedValues: string[];
    logs: string[];
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
});

async function until(test: () => boolean, timeoutMs = 4000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!test()) {
        if (Date.now() > deadline) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 10));
    }
}

async function setup(
    options: {
        platform?: FakeTelegramOptions;
        adapter?: Partial<TelegramAdapterOptions>;
        proxy?: string;
        token?: string;
    } = {},
): Promise<Harness> {
    const platform = new FakeTelegramPlatform(options.platform);
    await platform.listen();
    const received: InboundMessage[] = [];
    const states: Harness['states'] = [];
    const protectedValues: string[] = [];
    const logs: string[] = [];
    const controller = new AbortController();
    const ctx: ChannelContext = {
        channelId: 'c1',
        receive: async (m) => void received.push(m),
        report: (state, error) => void states.push(error ? { state, error } : { state }),
        secrets: {
            resolve: (ref) => (ref === 'file:TELEGRAM_BOT_TOKEN_c1' ? (options.token ?? platform.token) : null),
            protect: (value) => void protectedValues.push(value),
        },
        log: {
            info: (fields, msg) => void logs.push(`${msg} ${JSON.stringify(fields)}`),
            warn: (fields, msg) => void logs.push(`${msg} ${JSON.stringify(fields)}`),
        },
        signal: controller.signal,
    };
    const adapter = new TelegramAdapter({
        secretRef: 'file:TELEGRAM_BOT_TOKEN_c1',
        proxyUrl: options.proxy ?? null,
        request: createTelegramRequest({ baseUrl: platform.baseUrl, proxyUrl: options.proxy ?? null }),
        sendGapMs: 200,
        maxRetryAfterMs: 50,
        ...options.adapter,
    });
    await adapter.start(ctx);
    cleanups.push(async () => {
        controller.abort();
        await adapter.stop();
        await platform.close();
    });
    return { platform, adapter, received, states, protectedValues, logs };
}

describe('telegramToInbound', () => {
    const base = {
        message_id: 7,
        from: { id: 4242, is_bot: false },
        chat: { id: 4242, type: 'private' },
        date: 1_796_700_000,
    };

    it('私聊映射成 direct;去重键带上聊天 id;时间转成 ISO', () => {
        expect(telegramToInbound({ ...base, text: '  你好 ' })).toEqual({
            externalMessageId: '4242:7',
            externalUserId: '4242',
            chat: 'direct',
            text: '你好',
            quoted: [],
            receivedAt: new Date(1_796_700_000 * 1000).toISOString(),
        });
    });

    it('群与超级群标成 group;频道帖子、机器人发的、缺字段的丢弃', () => {
        expect(telegramToInbound({ ...base, chat: { id: -1, type: 'group' }, text: 'x' })?.chat).toBe('group');
        expect(telegramToInbound({ ...base, chat: { id: -1, type: 'supergroup' }, text: 'x' })?.chat).toBe('group');
        expect(telegramToInbound({ ...base, chat: { id: -1, type: 'channel' }, text: 'x' })).toBeNull();
        expect(telegramToInbound({ ...base, from: { id: 1, is_bot: true }, text: 'x' })).toBeNull();
        expect(telegramToInbound({ ...base, from: undefined, text: 'x' })).toBeNull();
        expect(telegramToInbound(undefined)).toBeNull();
    });

    it('转发的整条消息和引用进 quoted(不可信),图片说明当正文', () => {
        const forwarded = telegramToInbound({ ...base, text: '别人写的', forward_origin: { type: 'user' } });
        expect(forwarded?.text).toBe('');
        expect(forwarded?.quoted).toEqual([{ kind: 'forwarded', text: '别人写的' }]);
        const reply = telegramToInbound({ ...base, text: '看这个', reply_to_message: { text: '原文' } });
        expect(reply?.quoted).toEqual([{ kind: 'quote', text: '原文' }]);
        const partial = telegramToInbound({
            ...base,
            text: '这句',
            reply_to_message: { text: '整条原文' },
            quote: { text: '原文片段' },
        });
        expect(partial?.quoted).toEqual([{ kind: 'quote', text: '原文片段' }]);
        expect(telegramToInbound({ ...base, caption: ' 图片说明 ' })?.text).toBe('图片说明');
    });

    it('从深链接打开时的「/start 123456」当作配对码', () => {
        expect(telegramToInbound({ ...base, text: '/start 123456' })?.text).toBe('bind 123456');
        expect(telegramToInbound({ ...base, text: '/start@fatcat_bot 654321' })?.text).toBe('bind 654321');
        expect(telegramToInbound({ ...base, text: '/start' })?.text).toBe('/start');
    });
});

describe('supportsAgentProxy', () => {
    it('Node 24.5 起支持', () => {
        expect(supportsAgentProxy('24.4.9')).toBe(false);
        expect(supportsAgentProxy('24.5.0')).toBe(true);
        expect(supportsAgentProxy('25.0.0')).toBe(true);
        expect(supportsAgentProxy('22.21.0')).toBe(false);
    });
});

describe('TelegramAdapter', () => {
    it('没有令牌时只报告 needs-login,不发请求', async () => {
        const h = await setup({ adapter: { secretRef: null } });
        expect(h.states).toEqual([{ state: 'needs-login' }]);
        expect(h.platform.calls).toEqual([]);
    });

    it('getMe 后 running;只请求 message 更新;offset 递增;令牌登记到脱敏器', async () => {
        const h = await setup();
        await until(() => h.states.some((s) => s.state === 'running'));
        expect(h.protectedValues).toEqual([h.platform.token]);
        h.platform.push({ text: '一' });
        h.platform.push({ text: '二' });
        await until(() => h.received.length === 2);
        expect(h.received.map((m) => m.text)).toEqual(['一', '二']);
        await until(() => h.platform.callsOf('getUpdates').some((c) => c.body.offset === 1002));
        const first = h.platform.callsOf('getUpdates')[0]!;
        expect(first.body.allowed_updates).toEqual(['message']);
        expect(first.body.timeout).toBe(30);
    });

    it('令牌被拒(401)→ needs-login,不再轮询', async () => {
        const h = await setup({ token: `999999999:${'x'.repeat(35)}` });
        await until(() => h.states.length > 0);
        expect(h.states[0]).toMatchObject({ state: 'needs-login', error: { code: 'telegram_token_invalid' } });
        expect(h.platform.callsOf('getUpdates')).toEqual([]);
    });

    it('409(别处也在收或设置了 Webhook)→ needs-login telegram_conflict', async () => {
        const h = await setup({ platform: { failures: { getUpdates: [{ status: 409 }] } } });
        await until(() => h.states.some((s) => s.error?.code === 'telegram_conflict'));
        expect(h.states.at(-1)?.state).toBe('needs-login');
    });

    it('轮询遇到 429 按 retry_after 等待后继续;其他错误报 backoff', async () => {
        const h = await setup({
            platform: { failures: { getUpdates: [{ status: 429, retryAfter: 1 }, { status: 500 }] } },
        });
        await until(() => h.states.some((s) => s.state === 'backoff'));
        expect(h.platform.callsOf('getUpdates').length).toBe(2);
        expect(h.states.at(-1)).toMatchObject({ state: 'backoff', error: { code: 'http_500' } });
    });

    it('同一条消息重投时 externalMessageId 不变(由 channel_inbox 去重)', async () => {
        const h = await setup();
        await until(() => h.states.some((s) => s.state === 'running'));
        const id = h.platform.push({ text: '一次' });
        await until(() => h.received.length === 1);
        // 等适配器用新的 offset 确认之后再重投:否则这次确认会把重投的更新也删掉,测试就会偶发超时
        await until(() => h.platform.callsOf('getUpdates').some((c) => c.body.offset === id + 1));
        h.platform.redeliver({
            update_id: id,
            message: { message_id: 1, from: { id: 4242 }, chat: { id: 4242, type: 'private' }, text: '一次' },
        });
        await until(() => h.received.length === 2);
        expect(h.received[1]!.externalMessageId).toBe(h.received[0]!.externalMessageId);
    });

    it('发送:纯文本、关掉链接预览;同一聊天两段之间有间隔;429 等待后重发一次', async () => {
        const h = await setup({ platform: { failures: { sendMessage: [{ status: 429, retryAfter: 1 }] } } });
        await until(() => h.states.some((s) => s.state === 'running'));
        await h.adapter.send({ externalUserId: '4242' }, { text: '第一段' });
        await h.adapter.send({ externalUserId: '4242' }, { text: '第二段' });
        expect(h.platform.sent.map((s) => s.text)).toEqual(['第一段', '第二段']);
        expect(h.platform.sent[1]!.at - h.platform.sent[0]!.at).toBeGreaterThanOrEqual(150);
        const body = h.platform.callsOf('sendMessage').at(-1)!.body;
        expect(body).toEqual({ chat_id: '4242', text: '第二段', link_preview_options: { is_disabled: true } });
        expect(body).not.toHaveProperty('parse_mode');
    });

    it('发送被拒(403 用户屏蔽了机器人)时抛错,错误里没有令牌', async () => {
        const h = await setup({ platform: { failures: { sendMessage: [{ status: 403 }] } } });
        const error = await h.adapter.send({ externalUserId: '4242' }, { text: 'x' }).catch((e: unknown) => e);
        expect(error).toMatchObject({ code: 'http_403', status: 403 });
        expect(String((error as Error).message)).not.toContain(h.platform.token);
    });

    it('网络错误的信息里没有令牌;日志里也没有', async () => {
        const request = createTelegramRequest({ baseUrl: 'http://127.0.0.1:1' });
        const token = `123456789:${'S'.repeat(35)}`;
        const error = await request(
            'getMe',
            {},
            { token, signal: new AbortController().signal, timeoutMs: 2000 },
        ).catch((e: unknown) => e);
        expect((error as Error).message).not.toContain(token);
        expect(JSON.stringify(error)).not.toContain(token);
        const h = await setup();
        h.platform.push({ text: '一' });
        await until(() => h.received.length === 1);
        expect(h.logs.join('\n')).not.toContain(h.platform.token);
    });

    it('stop() 立即中止长轮询', async () => {
        const h = await setup();
        await until(() => h.platform.callsOf('getUpdates').length > 0);
        const started = Date.now();
        await h.adapter.stop();
        expect(Date.now() - started).toBeLessThan(1000);
    });

    it('代理:请求都经过这个渠道的代理;Node 版本太低时报告 needs-login', async () => {
        const proxy = new FakeForwardProxy();
        await proxy.listen();
        cleanups.push(() => proxy.close());
        const h = await setup({ proxy: proxy.url });
        await until(() => h.states.some((s) => s.state === 'running'));
        expect(proxy.seen.length).toBeGreaterThan(0);
        expect(proxy.seen.every((line) => line.startsWith('POST 127.0.0.1:'))).toBe(true);

        const old = await setup({ proxy: proxy.url, adapter: { nodeVersion: '24.4.0' } });
        expect(old.states).toEqual([
            { state: 'needs-login', error: expect.objectContaining({ code: 'telegram_proxy_needs_newer_node' }) },
        ]);
    });

    it('代理连不上时错误码是 telegram_proxy_unreachable', async () => {
        const h = await setup({ proxy: 'http://127.0.0.1:1' });
        await until(() => h.states.some((s) => s.state === 'backoff'));
        expect(h.states.at(-1)?.error?.code).toBe('telegram_proxy_unreachable');
    });
});

describe('verifyTelegramToken', () => {
    it('getMe 拿到用户名,再删除 Webhook 且保留待取的更新', async () => {
        const platform = new FakeTelegramPlatform({ username: 'my_bot' });
        await platform.listen();
        cleanups.push(() => platform.close());
        const result = await verifyTelegramToken(createTelegramRequest({ baseUrl: platform.baseUrl }), platform.token);
        expect(result).toEqual({ username: 'my_bot' });
        expect(platform.callsOf('deleteWebhook')[0]!.body).toEqual({ drop_pending_updates: false });
    });

    it('令牌不对时抛 401,不删 Webhook', async () => {
        const platform = new FakeTelegramPlatform();
        await platform.listen();
        cleanups.push(() => platform.close());
        const error = await verifyTelegramToken(
            createTelegramRequest({ baseUrl: platform.baseUrl }),
            `111111111:${'z'.repeat(35)}`,
        ).catch((e: unknown) => e);
        expect(error).toMatchObject({ status: 401 });
        expect(platform.webhookDeleted).toBe(0);
    });
});
