// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 假的微信 iLink 服务器(ADR 0018 第 5 节,内存压测用):扫码立刻确认,getupdates 长轮询,sendmessage 只计数。
// 接口与字段只依据公开协议说明,与 packages/channels/src/ilink.ts 一致。不连外网,不记录令牌与消息正文。
import { createServer } from 'node:http';

/**
 * @param {{ longPollMs?: number, multiBot?: boolean }} [options] longPollMs:没有消息时挂起多久再返回空结果(协议说明约 35 秒);
 *   multiBot:每次扫码发一个新的 bot_token(perf-fake-token-1、-2 …),消息按令牌分开排队,用于多个渠道同时连(ADR 0054 第 2.4 节)。
 *   不开时所有渠道共用 perf-fake-token 一个队列,和以前一样。
 * @returns {Promise<{ url: string, push(text: string, fromUserId?: string, token?: string): void,
 *   sent: (token?: string, toUserId?: string) => number, close(): Promise<void> }>}
 */
export async function startFakeIlink({ longPollMs = 25_000, multiBot = false } = {}) {
    const DEFAULT_TOKEN = 'perf-fake-token';
    /** 令牌 → { queue, wake } */
    const bots = new Map();
    const bot = (token) => {
        if (!bots.has(token)) bots.set(token, { queue: [], wake: null });
        return bots.get(token);
    };
    const tokenOf = (req) =>
        (multiBot ? /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] : null) ?? DEFAULT_TOKEN;
    let nextId = 1;
    let qrCount = 0;
    let sentCount = 0;
    /** `${token}\n${to_user_id}` → 条数 */
    const sentBy = new Map();
    const open = new Set();

    const readJson = (req) =>
        new Promise((resolve) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
                } catch {
                    resolve({});
                }
            });
        });
    const reply = (res, body) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    };

    const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://x').pathname;
        if (path === '/ilink/bot/get_bot_qrcode') {
            await readJson(req);
            qrCount += 1;
            const qrcode = multiBot ? `perf-qr-${qrCount}` : 'perf-qr';
            return reply(res, { ret: 0, qrcode, qrcode_img_content: 'https://example.test/perf-qr' });
        }
        if (path === '/ilink/bot/get_qrcode_status') {
            const n = /^perf-qr-(\d+)$/.exec(new URL(req.url, 'http://x').searchParams.get('qrcode') ?? '')?.[1];
            return reply(res, {
                status: 'confirmed',
                bot_token: multiBot && n ? `${DEFAULT_TOKEN}-${n}` : DEFAULT_TOKEN,
            });
        }
        if (path === '/ilink/bot/sendmessage') {
            const body = await readJson(req);
            sentCount += 1;
            const key = `${tokenOf(req)}\n${body.msg?.to_user_id ?? ''}`;
            sentBy.set(key, (sentBy.get(key) ?? 0) + 1);
            return reply(res, { ret: 0 });
        }
        if (path === '/ilink/bot/getupdates') {
            const body = await readJson(req);
            const box = bot(tokenOf(req));
            const answer = () => {
                const msgs = box.queue.splice(0, 10);
                reply(res, {
                    ret: 0,
                    msgs,
                    get_updates_buf: String(body.get_updates_buf || '0') + '.',
                    longpolling_timeout_ms: longPollMs,
                });
            };
            if (box.queue.length > 0) return answer();
            const timer = setTimeout(done, longPollMs);
            function done() {
                clearTimeout(timer);
                box.wake = null;
                answer();
            }
            box.wake = done;
            res.on('close', () => clearTimeout(timer));
            return;
        }
        res.writeHead(404).end();
    });
    server.on('connection', (socket) => {
        open.add(socket);
        socket.on('close', () => open.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    return {
        url: `http://127.0.0.1:${server.address().port}`,
        push(text, fromUserId = 'perf-owner', token = DEFAULT_TOKEN) {
            const id = nextId++;
            const box = bot(token);
            box.queue.push({
                message_id: id,
                from_user_id: fromUserId,
                message_type: 1,
                create_time_ms: Date.now(),
                context_token: `ctx-${id}`,
                item_list: [{ type: 1, text_item: { text } }],
            });
            box.wake?.();
        },
        sent: (token, toUserId) =>
            token === undefined ? sentCount : (sentBy.get(`${token}\n${toUserId ?? 'perf-owner'}`) ?? 0),
        close() {
            for (const s of open) s.destroy();
            return new Promise((resolve) => server.close(() => resolve()));
        },
    };
}
