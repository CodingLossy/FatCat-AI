// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 假的 Telegram Bot API(只用于测试,经 @fatcat-ai/channels/testing 导入):getMe、getUpdates(长轮询)、
// sendMessage、deleteWebhook,以及一个最小的转发代理(绝对地址形式的 HTTP 请求),不连任何真实服务,也不引入依赖。
import {
    createServer,
    request as httpRequest,
    type IncomingMessage,
    type Server,
    type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TelegramUpdate } from './telegram.js';

export interface FakeTelegramCall {
    method: string;
    token: string;
    body: Record<string, unknown>;
}

export interface FakeTelegramOptions {
    /** 平台认的令牌;其他令牌回 401。 */
    token?: string;
    username?: string;
    /** 给某个方法排好接下来的错误回答(按顺序用掉)。 */
    failures?: Record<string, { status: number; retryAfter?: number }[]>;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return {};
    try {
        return JSON.parse(text) as Record<string, unknown>;
    } catch {
        return {};
    }
}

function reply(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

export class FakeTelegramPlatform {
    readonly calls: FakeTelegramCall[] = [];
    readonly sent: { chatId: string; text: string; at: number }[] = [];
    webhookDeleted = 0;
    private readonly pending: TelegramUpdate[] = [];
    private nextUpdateId = 1000;
    private nextMessageId = 1;
    private waiters: (() => void)[] = [];
    private readonly server: Server;
    private readonly failures: Record<string, { status: number; retryAfter?: number }[]>;

    constructor(private readonly options: FakeTelegramOptions = {}) {
        this.failures = structuredClone(options.failures ?? {});
        this.server = createServer((req, res) => void this.handle(req, res));
    }

    get token(): string {
        return this.options.token ?? `123456789:${'T'.repeat(35)}`;
    }

    async listen(): Promise<void> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    }

    get baseUrl(): string {
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    async close(): Promise<void> {
        this.wake();
        this.server.closeAllConnections();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    /** 投一条私聊消息,返回它的 update_id。 */
    push(message: Partial<NonNullable<TelegramUpdate['message']>> & { fromId?: number; chatType?: string }): number {
        const { fromId = 4242, chatType = 'private', ...rest } = message;
        const update: TelegramUpdate = {
            update_id: this.nextUpdateId++,
            message: {
                message_id: this.nextMessageId++,
                from: { id: fromId, is_bot: false },
                chat: { id: chatType === 'private' ? fromId : -100, type: chatType },
                date: 1_796_700_000,
                ...rest,
            },
        };
        this.pending.push(update);
        this.wake();
        return update.update_id!;
    }

    /** 重投一条已经发过的更新(模拟平台没收到确认)。 */
    redeliver(update: TelegramUpdate): void {
        this.pending.push(update);
        this.wake();
    }

    callsOf(method: string): FakeTelegramCall[] {
        return this.calls.filter((c) => c.method === method);
    }

    private wake(): void {
        const waiters = this.waiters;
        this.waiters = [];
        for (const w of waiters) w();
    }

    private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
        const match = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '');
        const body = await readJson(req);
        if (!match) return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
        const [, token, method] = match as unknown as [string, string, string];
        this.calls.push({ method, token, body });
        if (token !== this.token) return reply(res, 401, { ok: false, error_code: 401, description: 'Unauthorized' });
        const failure = this.failures[method]?.shift();
        if (failure) {
            return reply(res, failure.status, {
                ok: false,
                error_code: failure.status,
                description: 'fake failure',
                ...(failure.retryAfter !== undefined ? { parameters: { retry_after: failure.retryAfter } } : {}),
            });
        }
        switch (method) {
            case 'getMe':
                return reply(res, 200, {
                    ok: true,
                    result: { id: 1, is_bot: true, username: this.options.username ?? 'fatcat_test_bot' },
                });
            case 'deleteWebhook':
                this.webhookDeleted += 1;
                return reply(res, 200, { ok: true, result: true });
            case 'sendMessage':
                this.sent.push({ chatId: String(body.chat_id), text: String(body.text), at: Date.now() });
                return reply(res, 200, { ok: true, result: { message_id: this.nextMessageId++ } });
            case 'getUpdates':
                return this.getUpdates(req, res, body);
            default:
                return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
        }
    }

    private async getUpdates(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): Promise<void> {
        const offset = typeof body.offset === 'number' ? body.offset : null;
        // offset 确认之前的更新
        if (offset !== null) {
            for (let i = this.pending.length - 1; i >= 0; i--) {
                if ((this.pending[i]!.update_id ?? 0) < offset) this.pending.splice(i, 1);
            }
        }
        if (this.pending.length === 0) {
            const timeout = Math.min(Number(body.timeout) || 0, 1) * 1000;
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, timeout);
                this.waiters.push(() => {
                    clearTimeout(timer);
                    resolve();
                });
                req.on('close', () => {
                    clearTimeout(timer);
                    resolve();
                });
            });
        }
        if (res.destroyed) return;
        reply(res, 200, { ok: true, result: this.pending.slice(0, 100) });
    }
}

/** 最小的转发代理:只处理绝对地址形式的 HTTP 请求(http.Agent 的 proxyEnv 对 http 目标就这样发),记下经过的请求。 */
export class FakeForwardProxy {
    readonly seen: string[] = [];
    private readonly server: Server;

    constructor() {
        this.server = createServer((req, res) => {
            this.seen.push(`${req.method} ${new URL(req.url ?? '/').host}`);
            const target = new URL(req.url ?? '/');
            const upstream = httpRequest(
                {
                    host: target.hostname,
                    port: target.port,
                    path: target.pathname,
                    method: req.method,
                    headers: req.headers,
                },
                (up) => {
                    res.writeHead(up.statusCode ?? 502, up.headers);
                    up.pipe(res);
                },
            );
            upstream.on('error', () => {
                res.writeHead(502);
                res.end();
            });
            req.pipe(upstream);
        });
    }

    async listen(): Promise<void> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    }

    get url(): string {
        return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    }

    async close(): Promise<void> {
        this.server.closeAllConnections();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }
}
