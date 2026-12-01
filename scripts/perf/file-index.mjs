// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 万级文件索引(ADR 0054 第 2.3 节):两个授权文件夹,每个 FILES 个小文本文件(默认 4800,加上文件夹约 4900 项,
// 在 walk.ts 每个授权目录 5000 项的上限以内,深度 1–6),一个文件夹里集中放 BULK 个文件用来翻页。
// 测:第一次完整同步的耗时与吞吐、同步期间 RSS 峰值、空闲 SETTLE_S 秒后的 RSS;没有变化时再同步一次;
// 改 100 个、加 50 个文件后的增量同步;「文件」分支翻页(GET /items/{id}/children)、搜索(GET /items/search)
// 与打开文件(GET /items/{id}/content)各 QUERIES 次的 P50 / P95。只报告,不拦截(ADR 0041)。
// 同步只登记文件名、大小、修改时间,不解析内容;知识库(要嵌入模型)不在这里测。
//
// 先 `pnpm build`,再运行:
//   node scripts/perf/file-index.mjs
//   FILES=1000 BULK=300 QUERIES=20 SETTLE_S=5 node scripts/perf/file-index.mjs   # 本机快速跑
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { assertSupportedPlatform, createClient, NODE_FLAGS, rssMiB, sampleRss, sleep, startServer } from './lib.mjs';
import { summarize, writeReport } from './report.mjs';

assertSupportedPlatform('file-index');
const FILES = Number(process.env.FILES ?? 4800);
const BULK = Number(process.env.BULK ?? 2000);
const QUERIES = Number(process.env.QUERIES ?? 100);
const SETTLE_S = Number(process.env.SETTLE_S ?? 60);
const ROOTS = 2;

const tree = mkdtempSync(join(tmpdir(), 'fatcat-perf-files-'));
const roots = Array.from({ length: ROOTS }, (_, r) => join(tree, `root-${r}`));
for (const dir of roots) mkdirSync(dir);

/** 第 i 个文件放在哪个文件夹:前 BULK 个放 bulk/,其余分到深度 1–6 的 ~100 个文件夹。 */
function folderOf(root, i) {
    if (i < BULK) return join(root, 'bulk');
    const n = i % 100;
    const depth = (n % 6) + 1;
    const parts = Array.from({ length: depth }, (_, d) => `d${d}-${n % (d + 3)}`);
    return join(root, ...parts);
}
const fileName = (r, i) => `note-${r}-${String(i).padStart(5, '0')}.md`;
function writeFiles(from, to, tag = '') {
    for (const [r, root] of roots.entries()) {
        for (let i = from; i < to; i++) {
            const dir = folderOf(root, i);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, fileName(r, i)), `# 笔记 ${r}-${i}${tag}\n\n压测用的小文件,第 ${i} 个。\n`);
        }
    }
}

const server = await startServer();
let failed = false;
try {
    console.log(`node flags: ${NODE_FLAGS.join(' ')}`);
    const owner = createClient(server.origin);
    await owner.api('POST', '/auth/setup', { username: 'owner', password: 'perf-test-password-1' });
    // 先授权空文件夹(授权会在后台同步一次),再生成文件,这样下面计时的是一次完整的第一次同步
    for (const [r, path] of roots.entries()) await owner.api('POST', '/fs/roots', { path, label: `perf-${r}` });
    await owner.api('POST', '/items/sync');
    await sleep(5000);
    const idle = await sampleRss(server.pid, 2000);
    console.log(`idle: ${idle} MiB`);

    const genStart = performance.now();
    writeFiles(0, FILES);
    console.log(`wrote ${FILES * ROOTS} files in ${Math.round(performance.now() - genStart)} ms`);

    /** 计时一次同步,同时每 100 ms 读一次 RSS。 */
    const timedSync = async () => {
        let peak = rssMiB(server.pid);
        const timer = setInterval(() => {
            peak = Math.max(peak, rssMiB(server.pid));
        }, 100);
        const started = performance.now();
        try {
            await owner.api('POST', '/items/sync');
        } finally {
            clearInterval(timer);
        }
        return { ms: Math.round(performance.now() - started), peak: Math.max(peak, rssMiB(server.pid)) };
    };

    const full = await timedSync();
    const perSecond = Math.round((FILES * ROOTS) / Math.max(0.001, full.ms / 1000));
    console.log(`first sync: ${full.ms} ms (${perSecond} files/s), peak ${full.peak} MiB`);
    const again = await timedSync();
    console.log(`sync with no changes: ${again.ms} ms`);

    // 改 100 个(内容和修改时间都变)、加 50 个
    const changed = Math.min(100, FILES);
    const future = new Date(Date.now() + 60_000);
    for (const [r, root] of roots.entries()) {
        for (let i = 0; i < changed / ROOTS; i++) {
            const path = join(folderOf(root, i), fileName(r, i));
            writeFileSync(path, `# 改过的笔记 ${r}-${i}\n`);
            utimesSync(path, future, future);
        }
    }
    writeFiles(FILES, FILES + 50 / ROOTS, ' (新)');
    const incremental = await timedSync();
    console.log(`sync after ${changed} changed and 50 new files: ${incremental.ms} ms`);

    await sleep(SETTLE_S * 1000);
    const settled = await sampleRss(server.pid, 2000);
    console.log(`idle ${SETTLE_S}s after: ${settled} MiB`);

    // 找到「文件」→ perf-0 → bulk,翻页
    const top = (await owner.api('GET', '/items/roots')).items.find((i) => i.type === 'files');
    if (!top) throw new Error('no 文件 root item');
    const rootItems = (await owner.api('GET', `/items/${top.id}/children?limit=50`)).items;
    const first = rootItems.find((i) => i.title === 'perf-0');
    if (!first) throw new Error('perf-0 is not listed');
    if (first.meta?.truncated) throw new Error('perf-0 was truncated by the walk limit; lower FILES');
    const bulk = (await owner.api('GET', `/items/${first.id}/children?limit=200`)).items.find(
        (i) => i.title === 'bulk',
    );
    if (!bulk) throw new Error('bulk folder is not listed');

    const pages = [];
    const fileIds = [];
    let cursor = null;
    while (pages.length < QUERIES) {
        const started = performance.now();
        const page = await owner.api(
            'GET',
            `/items/${bulk.id}/children?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        );
        pages.push(performance.now() - started);
        if (fileIds.length < QUERIES) fileIds.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
    }
    const listed = pages.length;

    const searches = [];
    for (let q = 0; q < QUERIES; q++) {
        const i = Math.floor((q * 7919) % FILES);
        const started = performance.now();
        const found = await owner.api('GET', `/items/search?q=${encodeURIComponent(fileName(q % ROOTS, i))}`);
        searches.push(performance.now() - started);
        if (q === 0 && found.items.length === 0) throw new Error(`search found nothing for ${fileName(0, i)}`);
    }

    const opens = [];
    for (const id of fileIds.slice(0, QUERIES)) {
        const started = performance.now();
        await owner.api('GET', `/items/${id}/content`);
        opens.push(performance.now() - started);
    }

    const list = summarize(pages);
    const search = summarize(searches);
    const open = summarize(opens);
    console.log(`children pages (${listed}): ${JSON.stringify(list)}`);
    console.log(`search: ${JSON.stringify(search)}`);
    console.log(`open: ${JSON.stringify(open)}`);

    const ms = (value) => ({ value, unit: 'ms' });
    const mib = (value) => ({ value, unit: 'MiB' });
    writeReport('file-index', {
        files: { value: FILES * ROOTS, unit: 'files', higherIsBetter: true },
        firstSync: ms(full.ms),
        firstSyncRate: { value: perSecond, unit: 'files/s', higherIsBetter: true },
        unchangedSync: ms(again.ms),
        incrementalSync: ms(incremental.ms),
        rssIdle: mib(idle),
        rssPeak: mib(Math.max(full.peak, again.peak, incremental.peak)),
        rssSettled: mib(settled),
        childrenP50: ms(list.p50),
        childrenP95: ms(list.p95),
        searchP50: ms(search.p50),
        searchP95: ms(search.p95),
        openP50: ms(open.p50),
        openP95: ms(open.p95),
    });
} catch (error) {
    console.error(`file-index: ${error.message}`);
    failed = true;
} finally {
    await server.stop();
    rmSync(tree, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
