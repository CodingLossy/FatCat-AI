// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Telegram 机器人令牌(ADR 0059 第 4 节):假的 Bot API 上走完「保存令牌 → getMe 校验、删 Webhook → 写进 secrets.yaml →
// 长轮询收私聊 → 配对回复 → 删除渠道删掉令牌」;API、日志与状态里都不出现令牌。
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeTelegramPlatform } from '@fatcat-ai/channels/testing';
import { Channel, ChannelStatus } from '@fatcat-ai/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestServer, jsonBody, sessionFrom, TEST_PASSWORD, type TestServer } from './test-helpers.js';

const until = async (cond: () => boolean | Promise<boolean>, ms = 5000) => {
    const end = Date.now() + ms;
    while (!(await cond())) {
        if (Date.now() > end) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 20));
    }
};

describe('Telegram bot token', () => {
    let platform: FakeTelegramPlatform;
    let s: TestServer;
    let req: (path: string, init?: RequestInit) => Promise<Response>;
    const secretsFile = () => join(s.dir, 'secrets.yaml');

    beforeEach(async () => {
        platform = new FakeTelegramPlatform({ username: 'family_bot' });
        await platform.listen();
        s = await createTestServer({}, { telegramPlatform: { baseUrl: platform.baseUrl } });
        const res = await s.app.request('/api/v1/auth/setup', jsonBody({ username: 'owner', password: TEST_PASSWORD }));
        const { cookie, csrf } = sessionFrom(res);
        const headers = { cookie, 'X-CSRF-Token': csrf, 'content-type': 'application/json' };
        req = async (path, init = {}) => s.app.request(path, { headers, ...init });
    });
    afterEach(async () => {
        await s.cleanup();
        await platform.close();
    });

    const createChannel = async (kind: 'telegram' | 'wechat' = 'telegram') => {
        const res = await req('/api/v1/channels', { method: 'POST', body: JSON.stringify({ kind, label: 'TG' }) });
        expect(res.status).toBe(201);
        const channel = Channel.parse(await res.json());
        await req(`/api/v1/channels/${channel.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: true }) });
        return channel;
    };
    const status = async (id: string) => ChannelStatus.parse(await (await req(`/api/v1/channels/${id}/status`)).json());
    const save = (id: string, body: unknown) =>
        req(`/api/v1/channels/${id}/telegram/credentials`, { method: 'PUT', body: JSON.stringify(body) });

    it('verifies and saves the token, long-polls, answers the bind command, and removes the token on delete', async () => {
        const original = '# keys\nDEEPSEEK_API_KEY: sk-test-0000\n';
        writeFileSync(secretsFile(), original, { mode: 0o600 });
        const channel = await createChannel();
        expect(channel.telegram).toEqual({ botUsername: null, proxyUrl: null });
        await until(async () => (await status(channel.id)).state === 'needs-login');

        const res = await save(channel.id, { botToken: platform.token });
        expect(res.status).toBe(204);
        expect(platform.webhookDeleted).toBe(1);
        const file = readFileSync(secretsFile(), 'utf8');
        expect(file.startsWith(original)).toBe(true);
        expect(file).toContain(`TELEGRAM_BOT_TOKEN_${channel.id}: '${platform.token}'`);
        const backups = readdirSync(join(s.dir, 'backups')).filter((f) => f.startsWith('secrets-'));
        expect(backups).toHaveLength(1);
        await until(async () => (await status(channel.id)).state === 'running');

        const pairing = (await (await req(`/api/v1/channels/${channel.id}/pairing`, { method: 'POST' })).json()) as {
            code: string;
        };
        platform.push({ fromId: 55519876, text: `/start ${pairing.code}` });
        await until(() => platform.sent.length === 1);
        expect(platform.sent[0]!.chatId).toBe('55519876');
        const bound = Channel.parse(await (await req(`/api/v1/channels/${channel.id}`)).json());
        expect(bound.binding?.maskedExternalUserId).toBe('****9876');
        expect(bound.telegram).toEqual({ botUsername: 'family_bot', proxyUrl: null });

        const bodies = [
            JSON.stringify(bound),
            JSON.stringify(await status(channel.id)),
            await (await req('/api/v1/channels')).text(),
            await (await req('/api/v1/settings/egress-targets')).text(),
        ].join('\n');
        expect(bodies).not.toContain(platform.token);
        expect(bodies).not.toContain('TELEGRAM_BOT_TOKEN_');
        expect(s.logs.join('')).not.toContain(platform.token);
        expect(s.logs.join('')).not.toContain('55519876');

        expect((await req(`/api/v1/channels/${channel.id}`, { method: 'DELETE' })).status).toBe(204);
        expect(readFileSync(secretsFile(), 'utf8')).toBe(original);
    });

    it('rejects a token Telegram does not accept with 400 and writes nothing', async () => {
        const channel = await createChannel();
        const wrong = `987654321:${'W'.repeat(35)}`;
        const res = await save(channel.id, { botToken: wrong });
        expect(res.status).toBe(400);
        expect(((await res.json()) as { code: string }).code).toBe('telegram_token_invalid');
        expect(existsSync(secretsFile()) ? readFileSync(secretsFile(), 'utf8') : '').not.toContain(wrong);
        expect(s.logs.join('')).not.toContain(wrong);
        expect(Channel.parse(await (await req(`/api/v1/channels/${channel.id}`)).json()).telegram?.botUsername).toBe(
            null,
        );
    });

    it('saves and clears the proxy address, and rejects one with credentials', async () => {
        const channel = await createChannel();
        const put = (body: unknown) =>
            req(`/api/v1/channels/${channel.id}/telegram/proxy`, { method: 'PUT', body: JSON.stringify(body) });
        expect((await put({ proxyUrl: 'http://127.0.0.1:7890/' })).status).toBe(204);
        let view = Channel.parse(await (await req(`/api/v1/channels/${channel.id}`)).json());
        expect(view.telegram?.proxyUrl).toBe('http://127.0.0.1:7890');
        expect((await put({ proxyUrl: 'http://user:pw@127.0.0.1:7890' })).status).toBe(400);
        expect((await put({ proxyUrl: 'socks5://127.0.0.1:1080' })).status).toBe(400);
        expect((await put({ proxyUrl: null })).status).toBe(204);
        view = Channel.parse(await (await req(`/api/v1/channels/${channel.id}`)).json());
        expect(view.telegram?.proxyUrl).toBe(null);
    });

    it('validates the body, answers 409 for a WeChat channel, 404 for an unknown one, 401 without a session', async () => {
        const tg = await createChannel();
        expect((await save(tg.id, { botToken: 'not-a-token' })).status).toBe(400);
        expect((await save(tg.id, {})).status).toBe(400);
        const wechat = await createChannel('wechat');
        expect((await save(wechat.id, { botToken: platform.token })).status).toBe(409);
        expect(
            (
                await req(`/api/v1/channels/${wechat.id}/telegram/proxy`, {
                    method: 'PUT',
                    body: JSON.stringify({ proxyUrl: null }),
                })
            ).status,
        ).toBe(409);
        expect((await save('01JC0000000000000000000000', { botToken: platform.token })).status).toBe(404);
        const anon = await s.app.request(`/api/v1/channels/${tg.id}/telegram/credentials`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ botToken: platform.token }),
        });
        expect(anon.status).toBe(401);
        expect(platform.callsOf('getMe')).toHaveLength(0);
    });
});
