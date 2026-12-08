// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Telegram 的服务器部分(ADR 0059 第 4 节):适配器工厂、令牌保存与代理设置。
// Bot Token 按 ADR 0022 第 9 节写进 secrets.yaml 的 TELEGRAM_BOT_TOKEN_<channelId>,渠道配置只记 file: 引用、
// 机器人用户名与代理地址。保存前先用 getMe 校验令牌,并删掉已有的 Webhook(保留待取的更新)。
import type { SecretStore } from '@fatcat-ai/providers';
import { normalizeTelegramProxyUrl, ServiceError, type TelegramCredentials } from '@fatcat-ai/shared';
import type { ChannelRecord, Repositories } from '@fatcat-ai/storage';
import {
    createTelegramRequest,
    TelegramAdapter,
    TelegramError,
    verifyTelegramToken,
    type TelegramRequest,
} from '../telegram.js';
import type { AdapterFactory, ChannelHub, ChannelLogger } from './hub.js';

export const telegramSecretKey = (channelId: string) => `TELEGRAM_BOT_TOKEN_${channelId}`;

export interface TelegramOptions {
    repos: Repositories;
    secrets: SecretStore;
    logger: ChannelLogger;
    /** 测试时指向假的 Bot API:给定代理地址,返回请求实现。生产用官方地址。 */
    request?: (proxyUrl: string | null) => TelegramRequest;
    now?: () => Date;
}

export class TelegramChannels {
    private hub: ChannelHub | null = null;
    private readonly now: () => Date;
    private readonly makeRequest: (proxyUrl: string | null) => TelegramRequest;

    constructor(private readonly options: TelegramOptions) {
        this.now = options.now ?? (() => new Date());
        this.makeRequest = options.request ?? ((proxyUrl) => createTelegramRequest({ proxyUrl }));
    }

    /** 由服务器在创建 ChannelHub 之后调用;保存令牌或代理后要重启渠道。 */
    attach(hub: ChannelHub): void {
        this.hub = hub;
    }

    readonly factory: AdapterFactory = (channel) => {
        const proxyUrl = channel.config.proxyUrl ?? null;
        return new TelegramAdapter({
            secretRef: channel.config.secretRef ?? null,
            proxyUrl,
            request: this.makeRequest(proxyUrl),
        });
    };

    /** 保存令牌:getMe 校验 → 删 Webhook → 写 secrets.yaml(先备份、只改这一行)→ 配置记引用与用户名 → 重启渠道。 */
    async saveCredentials(channel: ChannelRecord, credentials: TelegramCredentials): Promise<void> {
        const proxyUrl = channel.config.proxyUrl ?? null;
        let username: string | null;
        try {
            ({ username } = await verifyTelegramToken(this.makeRequest(proxyUrl), credentials.botToken));
        } catch (error) {
            const tg = error instanceof TelegramError ? error : null;
            if (tg?.status === 401 || tg?.status === 404) {
                throw new ServiceError(
                    400,
                    'telegram_token_invalid',
                    'Bad Request',
                    'Telegram rejected this bot token. Check it with @BotFather.',
                );
            }
            this.options.logger.warn(
                { channelId: channel.id, code: tg?.code ?? 'error', status: tg?.status ?? null },
                'could not verify the telegram token',
            );
            throw new ServiceError(
                502,
                'channel_unreachable',
                'Bad Gateway',
                tg?.code === 'telegram_proxy_unreachable'
                    ? 'Could not reach Telegram through the proxy; nothing was saved.'
                    : 'Could not reach Telegram to check the token; nothing was saved.',
            );
        }
        try {
            this.options.secrets.write(telegramSecretKey(channel.id), credentials.botToken, this.now());
        } catch (error) {
            this.options.logger.warn(
                { channelId: channel.id, code: (error as { code?: string }).code ?? 'secrets_write_failed' },
                'could not write the telegram token to secrets.yaml',
            );
            throw new ServiceError(
                500,
                'internal',
                'Internal Server Error',
                'The bot token could not be saved to secrets.yaml; the file was not changed.',
            );
        }
        const config: Record<string, string> = {
            ...channel.config,
            secretRef: `file:${telegramSecretKey(channel.id)}`,
        };
        if (username) config.botUsername = username;
        else delete config.botUsername;
        try {
            this.options.repos.channels.setConfig(channel.id, config);
        } catch (error) {
            // 配置没存上:删掉刚写的那一行,不留孤立的密钥
            this.forget(channel.id);
            throw error;
        }
        this.options.logger.info({ channelId: channel.id }, 'telegram token saved');
        await this.restart(channel.id);
    }

    /** 保存或清除这个渠道的代理,然后重启渠道。地址已由 TelegramProxy 校验过,这里再规范化一次。 */
    async saveProxy(channel: ChannelRecord, proxyUrl: string | null): Promise<void> {
        const config: Record<string, string> = { ...channel.config };
        const normalized = proxyUrl === null ? null : normalizeTelegramProxyUrl(proxyUrl);
        if (normalized) config.proxyUrl = normalized;
        else delete config.proxyUrl;
        this.options.repos.channels.setConfig(channel.id, config);
        this.options.logger.info({ channelId: channel.id, proxy: normalized !== null }, 'telegram proxy saved');
        await this.restart(channel.id);
    }

    /** 删除渠道时:从 secrets.yaml 删除 Bot Token(先备份、只删这一行);失败只记日志。 */
    forget(channelId: string): void {
        try {
            this.options.secrets.remove(telegramSecretKey(channelId), this.now());
        } catch (error) {
            this.options.logger.warn(
                { channelId, code: (error as { code?: string }).code ?? 'error' },
                'could not remove the telegram token from secrets.yaml',
            );
        }
    }

    private async restart(channelId: string): Promise<void> {
        const updated = this.options.repos.channels.byId(channelId);
        if (updated && this.hub) await this.hub.restart(updated);
    }
}
