// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 多账户、多渠道并发(ADR 0054 第 2.4 节):3 个账户(1 管理员 + 2 成员),每个账户一个微信渠道、一个 QQ 渠道、
// 一个网页会话,9 路同时发,每路 MESSAGES 条(默认 20),每路发完一条、收到回复后再发下一条,两条之间至少 PACE_MS
// (默认 3200 ms,渠道每分钟 20 条的限速以内)。假模型每次回复固定 MODEL_MS(默认 300 ms)。
// 测:每条消息从发出到收到完整回复的延迟 P50 / P95 / 最大值(按来源分),网页消息到 run-started 的等待(排队),
// RSS 峰值与结束后 SETTLE_S 秒的 RSS;回复送错渠道、送错人或少了是功能性失败。只报告,不拦截(ADR 0041)。
// 微信与 QQ 都是本地假服务;ilink-redirect.mjs / qq-redirect.mjs 预加载,把请求改到本地,服务器代码不改。
// 并发上限用 FATCAT_AI_MAX_RUNS_PER_ACCOUNT / FATCAT_AI_MAX_RUNS(不设就是默认的 2 / 6);REPORT_NAME 区分几轮。
//
// 先 `pnpm build`,再运行:
//   node scripts/perf/concurrency.mjs
//   FATCAT_AI_MAX_RUNS_PER_ACCOUNT=4 FATCAT_AI_MAX_RUNS=12 REPORT_NAME=concurrency-4x12 node scripts/perf/concurrency.mjs
//   MESSAGES=5 PACE_MS=500 SETTLE_S=5 node scripts/perf/concurrency.mjs   # 本机快速跑
import { performance } from 'node:perf_hooks';
import { FakeQqPlatform } from '../../packages/channels/dist/qq-fake.js';
import { startFakeIlink } from './fake-ilink.mjs';
import { startFakeOpenAI } from './fake-openai.mjs';
import {
    assertSupportedPlatform,
    createClient,
    NODE_FLAGS,
    rssMiB,
    sampleRss,
    setupOwner,
    sleep,
    startServer,
} from './lib.mjs';
import { summarize, writeReport } from './report.mjs';

assertSupportedPlatform('concurrency');
const MESSAGES = Number(process.env.MESSAGES ?? 20);
const PACE_MS = Number(process.env.PACE_MS ?? 3200);
const MODEL_MS = Number(process.env.MODEL_MS ?? 300);
const SETTLE_S = Number(process.env.SETTLE_S ?? 30);
const REPORT_NAME = process.env.REPORT_NAME ?? 'concurrency';
const ACCOUNTS = ['owner', 'member1', 'member2'];
const PASSWORD = 'perf-test-password-1';
const QQ_APP = { appId: '102030', appSecret: 'app-secret-value' };

/** 每个令牌都一样,这样几个 QQ 渠道各自换令牌时不会让别人的失效。 */
class PerfQqPlatform extends FakeQqPlatform {
    get currentToken() {
        return 'perf-qq-token';
    }
}

async function until(what, test, timeoutMs = 30_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        if (await test()) return;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await sleep(50);
    }
}

const model = await startFakeOpenAI({ totalDelayMs: MODEL_MS });
const ilink = await startFakeIlink({ multiBot: true, longPollMs: 5000 });
const qq = new PerfQqPlatform({ ...QQ_APP, gatewayUrl: () => 'wss://perf-gateway.qq.com/websocket' });
await qq.listen();
// 每个新连接:等 Identify,回 READY
const handshaken = new Set();
let watching = true;
const watcher = (async () => {
    while (watching) {
        for (const conn of qq.connections) {
            if (handshaken.has(conn)) continue;
            handshaken.add(conn);
            conn.waitFor((f) => f.op === 2, 10_000)
                .then(() => conn.send({ op: 0, s: 1, t: 'READY', d: { session_id: `perf-${handshaken.size}` } }))
                .catch(() => undefined);
        }
        await sleep(20);
    }
})();

const server = await startServer(
    { PERF_MODEL_KEY: 'perf-placeholder', FATCAT_AI_PERF_ILINK_URL: ilink.url, FATCAT_AI_PERF_QQ_URL: qq.apiBaseUrl },
    ['./ilink-redirect.mjs', './qq-redirect.mjs'],
);
let failed = false;
try {
    console.log(`node flags: ${NODE_FLAGS.join(' ')}`);
    // 只打印数字,不回显环境变量原文
    const runsEach = Number.parseInt(process.env.FATCAT_AI_MAX_RUNS_PER_ACCOUNT ?? '', 10);
    const runsAll = Number.parseInt(process.env.FATCAT_AI_MAX_RUNS ?? '', 10);
    console.log(
        `run limits: per account ${Number.isFinite(runsEach) ? runsEach : 'default'}, total ${Number.isFinite(runsAll) ? runsAll : 'default'}`,
    );
    const admin = await setupOwner(server.origin, model.url);
    const profile = (await admin.api('GET', '/models')).items[0];
    await admin.api('PATCH', `/models/${profile.id}`, { shared: true });

    const clients = [admin];
    for (const username of ACCOUNTS.slice(1)) {
        const { code } = await admin.api('POST', '/admin/users/invites', {});
        const member = createClient(server.origin);
        await member.api('POST', '/auth/invite/accept', { code, username, password: PASSWORD });
        clients.push(member);
    }

    /** 每个账户:一个微信渠道、一个 QQ 渠道(按顺序建,第 n 个微信渠道拿到第 n 个令牌,第 n 个 QQ 连接是它的)、一个网页会话。 */
    const sources = [];
    let qqSeq = 1;
    for (const [a, client] of clients.entries()) {
        const name = ACCOUNTS[a];
        const wx = await client.api('POST', '/channels', { kind: 'wechat', label: `wx-${name}` });
        await client.api('POST', `/channels/${wx.id}/wechat/login`);
        await until(
            'the QR login',
            async () => (await client.api('GET', `/channels/${wx.id}/wechat/login`)).state === 'confirmed',
        );
        const wxPairing = await client.api('POST', `/channels/${wx.id}/pairing`);
        await client.api('PATCH', `/channels/${wx.id}`, { enabled: true });
        await until(
            'the WeChat channel',
            async () => (await client.api('GET', `/channels/${wx.id}/status`)).state === 'running',
        );
        const token = `perf-fake-token-${a + 1}`;
        const wxUser = `wx-user-${name}`;
        ilink.push(`绑定 ${wxPairing.code}`, wxUser, token);
        await until('the WeChat binding', async () => (await client.api('GET', `/channels/${wx.id}`)).binding !== null);
        await until('the WeChat pairing reply', () => ilink.sent(token, wxUser) >= 1);

        const q = await client.api('POST', '/channels', { kind: 'qq', label: `qq-${name}` });
        await client.api('PUT', `/channels/${q.id}/qq/credentials`, QQ_APP);
        await client.api('PATCH', `/channels/${q.id}`, { enabled: true });
        const conn = await qq.connection(a + 1, 15_000);
        await until(
            'the QQ channel',
            async () => (await client.api('GET', `/channels/${q.id}/status`)).state === 'running',
        );
        const qqPairing = await client.api('POST', `/channels/${q.id}/pairing`);
        const openid = `qq-user-${name}`;
        const qqSent = () => qq.sent.filter((m) => m.openid === openid).length;
        const pushQq = (content) =>
            conn.send({
                op: 0,
                s: ++qqSeq,
                t: 'C2C_MESSAGE_CREATE',
                d: {
                    id: `perf-${qqSeq}`,
                    author: { user_openid: openid },
                    content,
                    timestamp: new Date().toISOString(),
                },
            });
        pushQq(`绑定 ${qqPairing.code}`);
        await until('the QQ binding', async () => (await client.api('GET', `/channels/${q.id}`)).binding !== null);
        await until('the QQ pairing reply', () => qqSent() >= 1);

        const session = (await client.api('POST', '/sessions', {})).id;
        sources.push(
            {
                name: `${name}/wechat`,
                kind: 'wechat',
                async send(text) {
                    const before = ilink.sent(token, wxUser);
                    const started = performance.now();
                    ilink.push(text, wxUser, token);
                    await until(`${name}/wechat reply`, () => ilink.sent(token, wxUser) > before, 60_000);
                    return { ms: performance.now() - started };
                },
            },
            {
                name: `${name}/qq`,
                kind: 'qq',
                async send(text) {
                    const before = qqSent();
                    const started = performance.now();
                    pushQq(text);
                    await until(`${name}/qq reply`, () => qqSent() > before, 60_000);
                    return { ms: performance.now() - started };
                },
            },
            {
                name: `${name}/web`,
                kind: 'web',
                async send(text) {
                    const r = await client.send(session, text);
                    if (r.end !== 'run-finished') throw new Error(`${name}/web: ${r.end}`);
                    return { ms: r.totalMs, startWait: r.runStartedMs, queued: r.queued };
                },
            },
        );
    }
    // 绑定过程的回复与这一分钟的限速计数先过去
    await sleep(Math.max(5000, PACE_MS * 2));
    const idle = await sampleRss(server.pid, 2000);
    console.log(`idle with ${clients.length} accounts and ${clients.length * 2} channels: ${idle} MiB`);

    let peak = idle;
    const sampler = setInterval(() => {
        peak = Math.max(peak, rssMiB(server.pid));
    }, 200);
    const turnsBefore = model.turns();
    const started = performance.now();
    const results = await Promise.all(
        sources.map(async (source) => {
            const out = [];
            for (let i = 0; i < MESSAGES; i++) {
                const t0 = performance.now();
                out.push(await source.send(`${source.name} 第 ${i + 1} 条:你好,今天怎么样?`));
                const left = PACE_MS - (performance.now() - t0);
                if (left > 0 && i < MESSAGES - 1) await sleep(left);
            }
            return { source, out };
        }),
    );
    clearInterval(sampler);
    const seconds = Math.round((performance.now() - started) / 1000);
    const modelTurns = model.turns() - turnsBefore;
    const expected = sources.length * MESSAGES;
    if (modelTurns < expected) throw new Error(`only ${modelTurns} model calls for ${expected} messages`);
    for (const c of clients) {
        for (const ch of (await c.api('GET', '/channels')).items) {
            const status = await c.api('GET', `/channels/${ch.id}/status`);
            if (status.rateLimitedCount > 0) throw new Error(`${ch.label}: ${status.rateLimitedCount} rate limited`);
        }
    }
    await sleep(SETTLE_S * 1000);
    const settled = await sampleRss(server.pid, 2000);

    const by = (kind) => results.filter((r) => r.source.kind === kind).flatMap((r) => r.out.map((o) => o.ms));
    const all = summarize(results.flatMap((r) => r.out.map((o) => o.ms)));
    const wechat = summarize(by('wechat'));
    const qqStats = summarize(by('qq'));
    const web = summarize(by('web'));
    const webRuns = results.filter((r) => r.source.kind === 'web').flatMap((r) => r.out);
    const startWait = summarize(webRuns.map((o) => o.startWait ?? 0));
    const queued = webRuns.filter((o) => o.queued).length;
    for (const r of results) console.log(`${r.source.name}: ${JSON.stringify(summarize(r.out.map((o) => o.ms)))}`);
    console.log(`${expected} messages in ${seconds}s; idle ${idle}, peak ${peak}, ${SETTLE_S}s after ${settled} MiB`);

    const ms = (value) => ({ value, unit: 'ms' });
    const mib = (value) => ({ value, unit: 'MiB' });
    writeReport(REPORT_NAME, {
        allP50: ms(all.p50),
        allP95: ms(all.p95),
        allMax: ms(all.max),
        wechatP95: ms(wechat.p95),
        qqP95: ms(qqStats.p95),
        webP95: ms(web.p95),
        webStartWaitP95: ms(startWait.p95),
        webQueued: { value: queued, unit: 'runs' },
        rssIdle: mib(idle),
        rssPeak: mib(peak),
        rssSettled: mib(settled),
        modelMs: ms(MODEL_MS),
    });
} catch (error) {
    console.error(`concurrency: ${error.message}`);
    failed = true;
} finally {
    watching = false;
    await watcher;
    await server.stop();
    await qq.close();
    await ilink.close();
    await model.close();
}
process.exit(failed ? 1 : 0);
