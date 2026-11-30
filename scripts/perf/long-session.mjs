// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 长会话(ADR 0054 第 2.2 节):一个会话连续 TURNS 轮(默认 500,假模型每轮回约 2 KiB),每 BLOCK 轮(默认 50)记一次
// 这一段的首 token 与整轮耗时(中位数)、主进程 RSS、db.sqlite 大小;结束后空闲 SETTLE_S 秒再读一次 RSS。
// 用来发现随轮数变慢(例如每轮读全部历史)或内存只涨不落。只报告,不拦截(ADR 0041):
// 最后一段比第一段慢 2 倍以上、或空闲后仍比开始时高 60 MiB 以上时输出 notice。
//
// 先 `pnpm build`,再运行:
//   node scripts/perf/long-session.mjs
//   TURNS=100 BLOCK=20 SETTLE_S=5 node scripts/perf/long-session.mjs   # 本机快速跑
import { join } from 'node:path';
import { startFakeOpenAI } from './fake-openai.mjs';
import {
    assertSupportedPlatform,
    fileMiB,
    NODE_FLAGS,
    rssMiB,
    sampleRss,
    setupOwner,
    sleep,
    startServer,
} from './lib.mjs';
import { summarize, writeReport } from './report.mjs';

assertSupportedPlatform('long-session');
const TURNS = Number(process.env.TURNS ?? 500);
const BLOCK = Number(process.env.BLOCK ?? 50);
const SETTLE_S = Number(process.env.SETTLE_S ?? 30);
/** 只用于提示:最后一段比第一段慢多少倍、空闲后比开始时高多少 MiB 时输出 notice(沿用 ADR 0018 规则 3 的 60 MiB)。 */
const SLOWDOWN_FACTOR = 2;
const ROLLBACK_MIB = 60;

const model = await startFakeOpenAI({ replyChars: 2000 });
const server = await startServer({ PERF_MODEL_KEY: 'perf-placeholder' });
let failed = false;
try {
    console.log(`node flags: ${NODE_FLAGS.join(' ')}`);
    const owner = await setupOwner(server.origin, model.url);
    const session = (await owner.api('POST', '/sessions', {})).id;
    await sleep(5000);
    const idle = await sampleRss(server.pid, 2000);
    const db = join(server.dataDir, 'db.sqlite');
    console.log(`idle before: ${idle} MiB`);

    const blocks = [];
    let peak = idle;
    let first = [];
    let total = [];
    for (let turn = 1; turn <= TURNS; turn++) {
        const r = await owner.send(session, `第 ${turn} 轮:继续说说刚才的计划,有什么要补充的?`);
        if (r.end !== 'run-finished' || r.firstTokenMs === null) throw new Error(`turn ${turn}: ${r.end}`);
        first.push(r.firstTokenMs);
        total.push(r.totalMs);
        if (turn % BLOCK === 0 || turn === TURNS) {
            const rss = rssMiB(server.pid);
            peak = Math.max(peak, rss);
            const block = {
                turn,
                firstTokenP50: summarize(first).p50,
                turnP50: summarize(total).p50,
                rss,
                dbMiB: fileMiB(db),
            };
            blocks.push(block);
            console.log(JSON.stringify(block));
            first = [];
            total = [];
        }
    }
    await sleep(SETTLE_S * 1000);
    const settled = await sampleRss(server.pid, 2000);
    console.log(`idle ${SETTLE_S}s after: ${settled} MiB (peak ${peak} MiB)`);

    const head = blocks[0];
    const tail = blocks.at(-1);
    const notices = [];
    if (tail.turnP50 > head.turnP50 * SLOWDOWN_FACTOR)
        notices.push(
            `turns got slower: ${head.turnP50} ms at turn ${head.turn}, ${tail.turnP50} ms at turn ${tail.turn}`,
        );
    if (settled - idle > ROLLBACK_MIB)
        notices.push(`RSS stayed ${Math.round(settled - idle)} MiB above idle ${SETTLE_S}s after the session`);
    const ms = (value) => ({ value, unit: 'ms' });
    const mib = (value) => ({ value, unit: 'MiB' });
    writeReport(
        'long-session',
        {
            firstBlockTurnP50: ms(head.turnP50),
            lastBlockTurnP50: ms(tail.turnP50),
            firstBlockFirstTokenP50: ms(head.firstTokenP50),
            lastBlockFirstTokenP50: ms(tail.firstTokenP50),
            rssIdle: mib(idle),
            rssPeak: mib(peak),
            rssSettled: mib(settled),
            dbSize: mib(tail.dbMiB),
        },
        notices,
    );
} catch (error) {
    console.error(`long-session: ${error.message}`);
    failed = true;
} finally {
    await server.stop();
    await model.close();
}
process.exit(failed ? 1 : 0);
