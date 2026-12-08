// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Telegram 令牌与代理保存(ADR 0059 第 4 节):先 getMe 校验再写 secrets.yaml,配置只记引用、用户名与代理;
// 删除渠道时只删这一行。
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Redactor, SecretStore } from '@fatcat-ai/providers';
import { createRepositories, openStorage, type Repositories } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTelegramRequest, TelegramAdapter } from '../telegram.js';
import { FakeTelegramPlatform } from '../telegram-fake.js';
import type { ChannelHub } from './hub.js';
import { toChannel } from './hub.js';
import { TelegramChannels, telegramSecretKey } from './telegram-channels.js';

let dir: string;
let close: () => void;
let repos: Repositories;
let ownerId: string;
let redactor: Redactor;
let secrets: SecretStore;
let platform: FakeTelegramPlatform;
const logs: string[] = [];

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-tg-'));
    const { conn } = await openStorage({ dataDir: dir });
    close = () => conn.close();
    repos = createRepositories(conn);
    ownerId = repos.owners.create({ username: 'owner', passwordHash: 'x' }).id;
    redactor = new Redactor();
    secrets = new SecretStore({ dataDir: dir, redactor, env: {} });
    platform = new FakeTelegramPlatform({ username: 'family_bot' });
    await platform.listen();
    logs.length = 0;
});

afterEach(async () => {
    close();
    await platform.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const make = (r: Repositories = repos) =>
    new TelegramChannels({
        repos: r,
        secrets,
        logger: {
            info: (fields, msg) => void logs.push(`${msg} ${JSON.stringify(fields)}`),
            warn: (fields, msg) => void logs.push(`${msg} ${JSON.stringify(fields)}`),
        },
        request: () => createTelegramRequest({ baseUrl: platform.baseUrl }),
        now: () => new Date('2026-12-08T00:00:00.000Z'),
    });

describe('TelegramChannels', () => {
    it('保存令牌:getMe 校验、删 Webhook,写进 secrets.yaml(先备份、其他行不变),配置记引用与用户名,然后重启', async () => {
        writeFileSync(join(dir, 'secrets.yaml'), '# 注释\nOTHER_KEY: keep-me\n', { mode: 0o600 });
        const channel = repos.channels.create(ownerId, { kind: 'telegram', label: 'Telegram' });
        const restarted: string[] = [];
        const tg = make();
        tg.attach({ restart: (c: { id: string }) => void restarted.push(c.id) } as unknown as ChannelHub);
        await tg.saveCredentials(channel, { botToken: platform.token });

        const file = readFileSync(join(dir, 'secrets.yaml'), 'utf8');
        expect(file).toBe(`# 注释\nOTHER_KEY: keep-me\n${telegramSecretKey(channel.id)}: '${platform.token}'\n`);
        expect(readdirSync(join(dir, 'backups')).some((f) => f.startsWith('secrets-'))).toBe(true);
        const saved = repos.channels.byId(channel.id)!;
        expect(saved.config).toEqual({ secretRef: `file:${telegramSecretKey(channel.id)}`, botUsername: 'family_bot' });
        expect(toChannel(saved).telegram).toEqual({ botUsername: 'family_bot', proxyUrl: null });
        expect(JSON.stringify(toChannel(saved))).not.toContain(platform.token);
        expect(platform.webhookDeleted).toBe(1);
        expect(restarted).toEqual([channel.id]);
        expect(redactor.redact(`x ${platform.token} y`)).not.toContain(platform.token);
        expect(logs.join('\n')).not.toContain(platform.token);
        expect(tg.factory(saved)).toBeInstanceOf(TelegramAdapter);

        tg.forget(channel.id);
        expect(readFileSync(join(dir, 'secrets.yaml'), 'utf8')).toBe('# 注释\nOTHER_KEY: keep-me\n');
    });

    it('令牌被 Telegram 拒绝时回 400,不写文件、不改配置', async () => {
        const channel = repos.channels.create(ownerId, { kind: 'telegram', label: 'Telegram' });
        await expect(
            make().saveCredentials(channel, { botToken: `111111111:${'z'.repeat(35)}` }),
        ).rejects.toMatchObject({ status: 400, code: 'telegram_token_invalid' });
        expect(readdirSync(dir)).not.toContain('secrets.yaml');
        expect(repos.channels.byId(channel.id)!.config).toEqual({});
        expect(platform.webhookDeleted).toBe(0);
    });

    it('连不上 Telegram 时回 502 channel_unreachable,不写文件', async () => {
        const channel = repos.channels.create(ownerId, { kind: 'telegram', label: 'Telegram' });
        const tg = new TelegramChannels({
            repos,
            secrets,
            logger: { info: () => undefined, warn: (f, m) => void logs.push(`${m} ${JSON.stringify(f)}`) },
            request: () => createTelegramRequest({ baseUrl: 'http://127.0.0.1:1' }),
        });
        await expect(tg.saveCredentials(channel, { botToken: platform.token })).rejects.toMatchObject({
            status: 502,
            code: 'channel_unreachable',
        });
        expect(readdirSync(dir)).not.toContain('secrets.yaml');
        expect(logs.join('\n')).not.toContain(platform.token);
    });

    it('保存配置失败时删掉刚写的令牌行,文件回到原样', async () => {
        const original = '# 注释\nOTHER_KEY: keep-me\n';
        writeFileSync(join(dir, 'secrets.yaml'), original, { mode: 0o600 });
        const channel = repos.channels.create(ownerId, { kind: 'telegram', label: 'Telegram' });
        const failing = {
            ...repos,
            channels: Object.assign(Object.create(repos.channels) as Repositories['channels'], {
                setConfig: () => {
                    throw new Error('disk full');
                },
            }),
        };
        await expect(make(failing).saveCredentials(channel, { botToken: platform.token })).rejects.toThrow('disk full');
        expect(readFileSync(join(dir, 'secrets.yaml'), 'utf8')).toBe(original);
    });

    it('代理:保存时规范化并重启;null 清除;令牌校验也经过代理设置', async () => {
        writeFileSync(join(dir, 'secrets.yaml'), 'OTHER_KEY: keep-me\n', { mode: 0o600 });
        const channel = repos.channels.create(ownerId, { kind: 'telegram', label: 'Telegram' });
        const seenProxies: (string | null)[] = [];
        const restarted: string[] = [];
        const tg = new TelegramChannels({
            repos,
            secrets,
            logger: { info: () => undefined, warn: () => undefined },
            request: (proxyUrl) => {
                seenProxies.push(proxyUrl);
                return createTelegramRequest({ baseUrl: platform.baseUrl });
            },
        });
        tg.attach({ restart: (c: { id: string }) => void restarted.push(c.id) } as unknown as ChannelHub);
        await tg.saveProxy(channel, 'http://127.0.0.1:7890/');
        expect(repos.channels.byId(channel.id)!.config).toEqual({ proxyUrl: 'http://127.0.0.1:7890' });
        await tg.saveCredentials(repos.channels.byId(channel.id)!, { botToken: platform.token });
        expect(seenProxies).toEqual(['http://127.0.0.1:7890']);
        expect(toChannel(repos.channels.byId(channel.id)!).telegram?.proxyUrl).toBe('http://127.0.0.1:7890');
        await tg.saveProxy(repos.channels.byId(channel.id)!, null);
        expect(repos.channels.byId(channel.id)!.config).not.toHaveProperty('proxyUrl');
        expect(restarted).toEqual([channel.id, channel.id, channel.id]);
    });
});
