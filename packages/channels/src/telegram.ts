// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Telegram 适配器(ADR 0059):只用 getUpdates 长轮询收消息,只处理私聊,只发纯文本。
// 资料只来自 Telegram 官方文档(core.telegram.org/bots/api 与 bots/faq),见 ADR 0059 第 0 节。
// Bot Token 出现在请求路径里:请求地址一律不进日志和错误信息。
// 出错时报告 backoff 由框架按指数退避重启;令牌不对或别处也在收这个机器人的消息时报告 needs-login,不再重试。
import http from 'node:http';
import https from 'node:https';
import { abortablePause } from './wechat.js';
import type {
    ChannelAdapter,
    ChannelCapabilities,
    ChannelContext,
    ChannelTarget,
    InboundMessage,
    OutboundMessage,
    QuotedContent,
} from './types.js';

export const TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
/** 长轮询等待时间(秒)与请求超时;超时要比等待时间长,否则空轮询会被当成失败。 */
const POLL_TIMEOUT_S = 30;
const POLL_REQUEST_TIMEOUT_MS = 40_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** 同一个聊天里两条消息至少隔这么久(官方 FAQ:每秒不超过 1 条)。 */
export const TELEGRAM_SEND_GAP_MS = 1000;
/** 429 时最多等这么久再试一次。 */
const MAX_RETRY_AFTER_MS = 60_000;
/** 响应体最大字节数;getUpdates 一次最多 100 条,正常远小于这个值。 */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const NETWORK_ERROR_CODES = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ENOTFOUND',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'EHOSTUNREACH',
]);

export class TelegramError extends Error {
    override readonly name = 'TelegramError';
    constructor(
        readonly code: string,
        message: string,
        /** HTTP 状态码(网络错误时为 null)。 */
        readonly status: number | null = null,
        /** 429 时平台要求等待的秒数。 */
        readonly retryAfter: number | null = null,
    ) {
        super(message);
    }
}

/** 一次 Bot API 调用的结果;`data` 是平台返回的 JSON(解析失败时为 null)。 */
export interface TelegramResponse {
    status: number;
    data: { ok?: unknown; result?: unknown; parameters?: { retry_after?: unknown } } | null;
}

/** 调用 Bot API 的方法;测试时换成假的。`token` 只用来拼路径,实现不得把地址写进错误或日志。 */
export type TelegramRequest = (
    method: string,
    body: Record<string, unknown>,
    options: { token: string; signal: AbortSignal; timeoutMs: number },
) => Promise<TelegramResponse>;

/** 代理需要 Node 24.5 起 http(s).Agent 的 proxyEnv。 */
export function supportsAgentProxy(version: string = process.versions.node): boolean {
    const [major, minor] = version.split('.').map(Number);
    return (major ?? 0) > 24 || ((major ?? 0) === 24 && (minor ?? 0) >= 5);
}

/**
 * 默认的请求实现:node:http / node:https(按基地址的协议),有代理时用带 proxyEnv 的 Agent,只作用于这个渠道。
 * 用 node:http(s) 而不是 fetch:fetch 不能按请求指定代理。
 */
export function createTelegramRequest(options: { baseUrl?: string; proxyUrl?: string | null } = {}): TelegramRequest {
    const base = new URL(options.baseUrl ?? TELEGRAM_API_BASE_URL);
    const secure = base.protocol === 'https:';
    const proxyEnv = options.proxyUrl ? { HTTPS_PROXY: options.proxyUrl, HTTP_PROXY: options.proxyUrl } : undefined;
    const agent = secure
        ? new https.Agent({ keepAlive: true, ...(proxyEnv ? { proxyEnv } : {}) })
        : new http.Agent({ keepAlive: true, ...(proxyEnv ? { proxyEnv } : {}) });
    return (method, body, { token, signal, timeoutMs }) =>
        new Promise<TelegramResponse>((resolve, reject) => {
            const payload = Buffer.from(JSON.stringify(body));
            const url = new URL(`${base.pathname.replace(/\/$/, '')}/bot${token}/${method}`, base);
            const request = (secure ? https : http).request(
                url,
                {
                    method: 'POST',
                    agent,
                    headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length },
                    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
                },
                (response) => {
                    const chunks: Buffer[] = [];
                    let size = 0;
                    response.on('data', (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > MAX_RESPONSE_BYTES) {
                            response.destroy();
                            reject(new TelegramError('response_too_large', 'The Telegram response was too large.'));
                            return;
                        }
                        chunks.push(chunk);
                    });
                    response.on('end', () => {
                        let data: TelegramResponse['data'];
                        try {
                            data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as TelegramResponse['data'];
                        } catch {
                            data = null;
                        }
                        resolve({ status: response.statusCode ?? 0, data });
                    });
                    response.on('error', () =>
                        reject(new TelegramError('network_error', 'Reading the Telegram response failed.')),
                    );
                },
            );
            // 不把底层错误原样抛出:它的信息里可能带着含令牌的地址
            request.on('error', (error: NodeJS.ErrnoException) => {
                if (signal.aborted) return reject(new TelegramError('aborted', 'The request was stopped.'));
                const code = error.name === 'TimeoutError' || error.code === 'ABORT_ERR' ? 'timeout' : 'network_error';
                const proxyFailed = Boolean(proxyEnv) && NETWORK_ERROR_CODES.has(error.code ?? '');
                reject(
                    new TelegramError(
                        proxyFailed ? 'telegram_proxy_unreachable' : code,
                        proxyFailed
                            ? 'Could not reach Telegram through the proxy.'
                            : code === 'timeout'
                              ? 'The Telegram request timed out.'
                              : 'Could not reach the Telegram API.',
                    ),
                );
            });
            request.end(payload);
        });
}

interface TelegramUser {
    id?: number;
    is_bot?: boolean;
}

interface TelegramChat {
    id?: number;
    type?: string;
}

/** Message 里用到的字段(官方 Bot API · Message)。 */
export interface TelegramMessage {
    message_id?: number;
    from?: TelegramUser;
    chat?: TelegramChat;
    date?: number;
    text?: string;
    caption?: string;
    reply_to_message?: { text?: string; caption?: string };
    quote?: { text?: string };
    forward_origin?: unknown;
}

export interface TelegramUpdate {
    update_id?: number;
    message?: TelegramMessage;
}

const START_WITH_CODE = /^\/start(?:@\w+)?\s+(\d{6})$/;

/** 把一条私聊或群消息转成框架的入站消息;机器人发的、频道帖子、缺字段的返回 null。 */
export function telegramToInbound(
    message: TelegramMessage | undefined,
    now: () => Date = () => new Date(),
): InboundMessage | null {
    if (!message || typeof message.message_id !== 'number') return null;
    const from = message.from;
    const chat = message.chat;
    if (!from || typeof from.id !== 'number' || from.is_bot) return null;
    if (!chat || typeof chat.id !== 'number') return null;
    let kind: InboundMessage['chat'];
    if (chat.type === 'private') kind = 'direct';
    else if (chat.type === 'group' || chat.type === 'supergroup') kind = 'group';
    else return null;
    const own = (message.text ?? message.caption ?? '').trim();
    const quoted: QuotedContent[] = [];
    let text = own;
    if (message.forward_origin) {
        // 转发来的整条消息是别人写的
        if (own) quoted.push({ kind: 'forwarded', text: own });
        text = '';
    }
    const quote = message.quote?.text?.trim();
    const replied = (message.reply_to_message?.text ?? message.reply_to_message?.caption ?? '').trim();
    if (quote) quoted.push({ kind: 'quote', text: quote });
    else if (replied) quoted.push({ kind: 'quote', text: replied });
    // 从 t.me/<bot>?start=<配对码> 打开时,Telegram 发的是「/start 123456」
    const start = START_WITH_CODE.exec(text);
    if (start) text = `bind ${start[1]}`;
    const created = typeof message.date === 'number' ? new Date(message.date * 1000) : null;
    return {
        externalMessageId: `${chat.id}:${message.message_id}`,
        externalUserId: String(from.id),
        chat: kind,
        text,
        quoted,
        receivedAt: (created && !Number.isNaN(created.getTime()) ? created : now()).toISOString(),
    };
}

export interface TelegramAdapterOptions {
    /** Bot Token 的密钥引用(file:TELEGRAM_BOT_TOKEN_<channelId>);未设置时为 null。 */
    secretRef: string | null;
    /** 这个渠道的 HTTP(S) 代理;null 直连。 */
    proxyUrl?: string | null;
    /** 测试时换成指向本机假平台的实现;生产用 createTelegramRequest。 */
    request?: TelegramRequest;
    /** 测试时调小发送间隔与 429 等待。 */
    sendGapMs?: number;
    maxRetryAfterMs?: number;
    now?: () => number;
    /** 测试时注入 Node 版本。 */
    nodeVersion?: string;
}

export class TelegramAdapter implements ChannelAdapter {
    readonly kind = 'telegram' as const;
    /** 平台按字符计 4096;UTF-8 的 4096 字节一定不超过 4096 个字符(ADR 0059 第 3.4 节)。 */
    readonly capabilities: ChannelCapabilities = { markup: 'none', maxTextBytes: 4096, voiceTranscript: false };
    private readonly stopper = new AbortController();
    private loop: Promise<void> | null = null;
    private token: string | null = null;
    private offset: number | null = null;
    private readonly lastSent = new Map<string, number>();
    private readonly request: TelegramRequest;
    private readonly now: () => number;

    constructor(private readonly options: TelegramAdapterOptions) {
        this.request = options.request ?? createTelegramRequest({ proxyUrl: options.proxyUrl ?? null });
        this.now = options.now ?? Date.now;
    }

    start(ctx: ChannelContext): Promise<void> {
        this.token = this.options.secretRef ? ctx.secrets.resolve(this.options.secretRef) : null;
        if (!this.token) {
            // 还没填令牌不算错误:只显示「需要填写令牌」
            ctx.report('needs-login');
            return Promise.resolve();
        }
        ctx.secrets.protect(this.token);
        if (this.options.proxyUrl && !supportsAgentProxy(this.options.nodeVersion)) {
            ctx.report('needs-login', {
                code: 'telegram_proxy_needs_newer_node',
                message: 'A proxy for Telegram needs Node.js 24.5 or later. Upgrade Node.js or clear the proxy.',
            });
            return Promise.resolve();
        }
        const signal = AbortSignal.any([ctx.signal, this.stopper.signal]);
        this.loop = this.run(ctx, signal);
        return Promise.resolve();
    }

    async stop(): Promise<void> {
        this.stopper.abort();
        await this.loop?.catch(() => undefined);
        this.loop = null;
    }

    /** 同一个聊天的两段之间至少隔 1 秒;429 按 retry_after 等一次再发,其他错误抛给框架。 */
    async send(target: ChannelTarget, message: OutboundMessage): Promise<void> {
        if (!this.token) throw new TelegramError('not_configured', 'The Telegram bot has no token.');
        const gap = this.options.sendGapMs ?? TELEGRAM_SEND_GAP_MS;
        const last = this.lastSent.get(target.externalUserId);
        if (last !== undefined && this.now() - last < gap) {
            await abortablePause(gap - (this.now() - last), this.stopper.signal);
        }
        const body = {
            chat_id: target.externalUserId,
            text: message.text,
            // 链接预览会让 Telegram 服务器去抓回复里的链接
            link_preview_options: { is_disabled: true },
        };
        try {
            await this.call('sendMessage', body, REQUEST_TIMEOUT_MS, this.stopper.signal);
        } catch (error) {
            if (!(error instanceof TelegramError) || error.status !== 429) throw error;
            await abortablePause(this.retryDelay(error), this.stopper.signal);
            await this.call('sendMessage', body, REQUEST_TIMEOUT_MS, this.stopper.signal);
        } finally {
            this.lastSent.set(target.externalUserId, this.now());
            if (this.lastSent.size > 500) this.lastSent.delete(this.lastSent.keys().next().value!);
        }
    }

    private retryDelay(error: TelegramError): number {
        const seconds = error.retryAfter ?? 1;
        return Math.min(Math.max(seconds, 1) * 1000, this.options.maxRetryAfterMs ?? MAX_RETRY_AFTER_MS);
    }

    private async call(
        method: string,
        body: Record<string, unknown>,
        timeoutMs: number,
        signal: AbortSignal,
    ): Promise<unknown> {
        const { status, data } = await this.request(method, body, { token: this.token!, signal, timeoutMs });
        if (status === 200 && data?.ok === true) return data.result;
        const retry = Number(data?.parameters?.retry_after);
        throw new TelegramError(
            `http_${status}`,
            `The Telegram API answered ${status}.`,
            status,
            Number.isFinite(retry) && retry > 0 ? retry : null,
        );
    }

    private async run(ctx: ChannelContext, signal: AbortSignal): Promise<void> {
        try {
            await this.call('getMe', {}, REQUEST_TIMEOUT_MS, signal);
            ctx.report('running');
            while (!signal.aborted) {
                const body: Record<string, unknown> = { timeout: POLL_TIMEOUT_S, allowed_updates: ['message'] };
                if (this.offset !== null) body.offset = this.offset;
                let result: unknown;
                try {
                    result = await this.call('getUpdates', body, POLL_REQUEST_TIMEOUT_MS, signal);
                } catch (error) {
                    if (error instanceof TelegramError && error.status === 429) {
                        await abortablePause(this.retryDelay(error), signal);
                        continue;
                    }
                    throw error;
                }
                const updates = Array.isArray(result) ? (result as TelegramUpdate[]) : [];
                for (const update of updates) {
                    if (signal.aborted) return;
                    if (typeof update.update_id === 'number') this.offset = update.update_id + 1;
                    const inbound = telegramToInbound(update.message);
                    if (!inbound) continue;
                    // 一条一条交给框架,处理完再交下一条;重投的由 channel_inbox 去重
                    ctx.log.info({ type: 'text', length: inbound.text.length }, 'telegram message');
                    try {
                        await ctx.receive(inbound);
                    } catch {
                        ctx.log.warn({ code: 'receive_failed' }, 'telegram message handling failed');
                    }
                }
            }
        } catch (error) {
            if (signal.aborted) return;
            const tg = error instanceof TelegramError ? error : null;
            if (tg?.status === 401 || tg?.status === 404) {
                // 令牌格式对但不存在时平台回 404
                ctx.report('needs-login', {
                    code: 'telegram_token_invalid',
                    message: 'The Telegram bot token was rejected. Check it with @BotFather and save it again.',
                });
                return;
            }
            if (tg?.status === 409) {
                ctx.report('needs-login', {
                    code: 'telegram_conflict',
                    message:
                        'This bot is also receiving updates elsewhere (or has a webhook). Stop the other one, then save the token again.',
                });
                return;
            }
            const code = tg?.code ?? 'connect_failed';
            ctx.log.warn({ code, status: tg?.status ?? null }, 'telegram polling failed');
            ctx.report('backoff', { code, message: tg?.message ?? 'Connecting to Telegram failed.' });
        }
    }
}

/** 保存令牌时的校验(ADR 0059 第 4 节):getMe 拿用户名,再删掉 Webhook(保留待取的更新)。 */
export async function verifyTelegramToken(
    request: TelegramRequest,
    token: string,
    signal: AbortSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2),
): Promise<{ username: string | null }> {
    const call = async (method: string, body: Record<string, unknown>) => {
        const { status, data } = await request(method, body, { token, signal, timeoutMs: REQUEST_TIMEOUT_MS });
        if (status === 200 && data?.ok === true) return data.result;
        throw new TelegramError(`http_${status}`, `The Telegram API answered ${status}.`, status);
    };
    const me = (await call('getMe', {})) as { username?: unknown } | null;
    await call('deleteWebhook', { drop_pending_updates: false });
    return { username: typeof me?.username === 'string' ? me.username : null };
}
