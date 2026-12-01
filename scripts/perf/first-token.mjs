// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 首 token 开销(ADR 0054 第 2.1 节):发出消息到 SSE 里第一个 text-delta 的毫秒数。假模型收到请求后立刻返回第一块,
// 所以测到的几乎全是服务器自己的开销(鉴权、读会话、记忆召回、拼上下文、写库、调模型前的准备)。
// 三种条件:空库(每次新会话)、1 万条记忆(召回开着,每次新会话)、已有 200 轮历史的会话。只报告,不拦截(ADR 0041)。
//
// 先 `pnpm build`,再运行:
//   node scripts/perf/first-token.mjs
//   SAMPLES=20 MEMORIES=2000 HISTORY=50 node scripts/perf/first-token.mjs   # 本机快速跑
// Windows 上同样用 node 运行(PowerShell 里先 `$env:SAMPLES='20'` 等)。
import { performance } from 'node:perf_hooks';
import { startFakeOpenAI } from './fake-openai.mjs';
import { assertSupportedPlatform, NODE_FLAGS, setupOwner, startServer } from './lib.mjs';
import { summarize, writeReport } from './report.mjs';

assertSupportedPlatform('first-token');
const SAMPLES = Number(process.env.SAMPLES ?? 50);
const MEMORIES = Number(process.env.MEMORIES ?? 10_000);
const HISTORY = Number(process.env.HISTORY ?? 200);
const WARMUP = 5;

const model = await startFakeOpenAI({ replyChars: 200 });
const server = await startServer({ PERF_MODEL_KEY: 'perf-placeholder' });
let failed = false;
try {
    console.log(`node flags: ${NODE_FLAGS.join(' ')}`);
    const owner = await setupOwner(server.origin, model.url);
    const newSession = async () => (await owner.api('POST', '/sessions', {})).id;

    /** 发 n 条消息,每条都要正常结束并有 text-delta;返回首 token 毫秒数。 */
    let recalled = 0;
    const measure = async (n, sessionFor, label, text = '今天的安排是什么?') => {
        const values = [];
        recalled = 0;
        for (let i = 0; i < n; i++) {
            const r = await owner.send(await sessionFor(i), `${label} 第 ${i + 1} 条:${text}`);
            if (r.end !== 'run-finished' || r.firstTokenMs === null) throw new Error(`${label} #${i + 1}: ${r.end}`);
            values.push(r.firstTokenMs);
            recalled += r.memoriesUsed;
        }
        return summarize(values);
    };

    await measure(WARMUP, newSession, 'warm-up');
    const empty = await measure(SAMPLES, newSession, 'empty');
    console.log(`empty database: ${JSON.stringify(empty)}`);

    const history = await newSession();
    const historyStart = performance.now();
    for (let i = 0; i < HISTORY; i++) {
        const r = await owner.send(history, `历史第 ${i + 1} 轮`);
        if (r.end !== 'run-finished') throw new Error(`history turn ${i + 1}: ${r.end}`);
    }
    console.log(`built ${HISTORY} turns in ${Math.round((performance.now() - historyStart) / 1000)} s`);
    const long = await measure(SAMPLES, () => history, 'history');
    console.log(`session with ${HISTORY} turns: ${JSON.stringify(long)}`);

    const seedStart = performance.now();
    for (let i = 0; i < MEMORIES; i++) {
        await owner.api('POST', '/memory', {
            text: `压测记忆 ${i}:第 ${i % 97} 号项目每周 ${(i % 7) + 1} 开例会,负责人编号 ${i}`,
            memType: 'semantic',
        });
    }
    const seedSeconds = Math.round((performance.now() - seedStart) / 1000);
    console.log(`saved ${MEMORIES} memories in ${seedSeconds} s`);
    // 问题和记忆用同样的词,召回才真的有东西可找
    const recall = await measure(SAMPLES, newSession, 'memories', '第 3 号项目的例会是星期几?负责人是谁?');
    const perTurn = Math.round((recalled / SAMPLES) * 10) / 10;
    console.log(`${MEMORIES} memories: ${JSON.stringify(recall)}, ${perTurn} memories used per turn`);

    const ms = (value) => ({ value, unit: 'ms' });
    writeReport('first-token', {
        emptyP50: ms(empty.p50),
        emptyP95: ms(empty.p95),
        emptyMax: ms(empty.max),
        historyP50: ms(long.p50),
        historyP95: ms(long.p95),
        historyMax: ms(long.max),
        memoriesP50: ms(recall.p50),
        memoriesP95: ms(recall.p95),
        memoriesMax: ms(recall.max),
        memorySeedSeconds: { value: seedSeconds, unit: 's' },
        memoriesUsedPerTurn: { value: perTurn, unit: 'memories', higherIsBetter: true },
    });
    if (MEMORIES > 0 && recalled === 0)
        console.log('::notice::no memory was used in the recall condition (report only)');
    if (model.turns() < WARMUP + SAMPLES * 3 + HISTORY) {
        console.log(`FAIL: the model saw ${model.turns()} requests`);
        failed = true;
    }
} catch (error) {
    console.error(`first-token: ${error.message}`);
    failed = true;
} finally {
    await server.stop();
    await model.close();
}
process.exit(failed ? 1 : 0);
