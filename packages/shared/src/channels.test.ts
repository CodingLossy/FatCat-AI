// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { describe, expect, it } from 'vitest';
import {
    Channel,
    ChannelCreate,
    ChannelKind,
    ChannelPairing,
    ChannelPatch,
    isSupportedTimeZone,
    QqCredentials,
    TelegramCredentials,
    TelegramProxy,
    normalizeTelegramProxyUrl,
    TimeZoneName,
} from './index.js';

const ID = '01JC0000000000000000000000';
const NOW = '2026-11-11T08:00:00.000Z';

describe('channels (ADR 0022)', () => {
    it('wechat、qq(ADR 0052)与 telegram(ADR 0059);企业微信推迟,未知 kind 被拒绝', () => {
        expect(ChannelKind.options).toEqual(['wechat', 'qq', 'telegram']);
        expect(ChannelCreate.safeParse({ kind: 'wecom', label: '企业微信' }).success).toBe(false);
        expect(ChannelCreate.parse({ kind: 'wechat', label: '  微信 ' })).toEqual({ kind: 'wechat', label: '微信' });
    });

    it('Channel 不带密钥字段;多余字段被剥掉', () => {
        const parsed = Channel.parse({
            id: ID,
            kind: 'wechat',
            label: '微信',
            enabled: false,
            sessionId: null,
            binding: { maskedExternalUserId: '****a1b2', boundAt: NOW },
            notifyDegraded: false,
            createdAt: NOW,
            updatedAt: NOW,
            tokenRef: 'file:ILINK_TOKEN',
        });
        expect(parsed).not.toHaveProperty('tokenRef');
    });

    it('ChannelPatch 只接受已知字段且至少一个', () => {
        expect(ChannelPatch.safeParse({}).success).toBe(false);
        expect(ChannelPatch.safeParse({ kind: 'wechat' }).success).toBe(false);
        expect(ChannelPatch.safeParse({ enabled: true }).success).toBe(true);
    });

    it('配对码是 6 位数字', () => {
        expect(ChannelPairing.safeParse({ code: '012345', expiresAt: NOW }).success).toBe(true);
        expect(ChannelPairing.safeParse({ code: '12345', expiresAt: NOW }).success).toBe(false);
        expect(ChannelPairing.safeParse({ code: '12345a', expiresAt: NOW }).success).toBe(false);
    });
});

describe('time zones (ADR 0023)', () => {
    it('接受 IANA 区域名与 UTC', () => {
        for (const tz of [
            'Asia/Shanghai',
            'America/Los_Angeles',
            'UTC',
            'Etc/GMT+8',
            'America/Argentina/Buenos_Aires',
        ]) {
            expect(isSupportedTimeZone(tz), tz).toBe(true);
        }
    });

    it('拒绝固定偏移、缩写与不存在的名字', () => {
        for (const tz of ['+08:00', 'CST', 'GMT', 'Mars/Olympus', '', 'Asia/Shanghai; rm -rf']) {
            expect(TimeZoneName.safeParse(tz).success, tz).toBe(false);
        }
    });

    it('QqCredentials:AppID 只含数字,AppSecret 非空且不超过 128;不接受多余字段', () => {
        expect(QqCredentials.parse({ appId: ' 102030 ', appSecret: ' s3cret ' })).toEqual({
            appId: '102030',
            appSecret: 's3cret',
        });
        expect(QqCredentials.safeParse({ appId: 'abc', appSecret: 'x' }).success).toBe(false);
        expect(QqCredentials.safeParse({ appId: '1', appSecret: '' }).success).toBe(false);
        expect(QqCredentials.safeParse({ appId: '1', appSecret: 'x'.repeat(129) }).success).toBe(false);
        expect(QqCredentials.safeParse({ appId: '1', appSecret: 'x', secretRef: 'env:X' }).success).toBe(false);
    });

    it('TelegramCredentials:只接受「数字:令牌」格式,去掉首尾空白;不接受多余字段', () => {
        const token = `123456789:${'a'.repeat(35)}`;
        expect(TelegramCredentials.parse({ botToken: ` ${token} ` })).toEqual({ botToken: token });
        expect(TelegramCredentials.safeParse({ botToken: 'abc' }).success).toBe(false);
        expect(TelegramCredentials.safeParse({ botToken: `12:${'a'.repeat(35)}` }).success).toBe(false);
        expect(TelegramCredentials.safeParse({ botToken: `123456789:${'a'.repeat(20)}` }).success).toBe(false);
        expect(TelegramCredentials.safeParse({ botToken: token, secretRef: 'env:X' }).success).toBe(false);
    });

    it('TelegramProxy:只接受不带账号、路径和查询串的 http(s) 地址;null 表示直连', () => {
        expect(normalizeTelegramProxyUrl(' http://127.0.0.1:7890 ')).toBe('http://127.0.0.1:7890');
        expect(normalizeTelegramProxyUrl('https://proxy.example.com/')).toBe('https://proxy.example.com');
        for (const bad of [
            'socks5://127.0.0.1:1080',
            'http://user:pass@127.0.0.1:7890',
            'http://127.0.0.1:7890/path',
            'http://127.0.0.1:7890/?a=1',
            'http://127.0.0.1:7890/#x',
            'not a url',
        ]) {
            expect(normalizeTelegramProxyUrl(bad), bad).toBeNull();
            expect(TelegramProxy.safeParse({ proxyUrl: bad }).success, bad).toBe(false);
        }
        expect(TelegramProxy.parse({ proxyUrl: null })).toEqual({ proxyUrl: null });
        expect(TelegramProxy.safeParse({ proxyUrl: null, extra: 1 }).success).toBe(false);
    });
});
