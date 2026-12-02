// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 备份 / 恢复耗时(ADR 0054 第 2.5 节)。先造一个「用过一阵」的数据目录:MEMORIES 条记忆(默认 1 万,同 2.2 节)、
// 两个授权文件夹共 2 × FILES 个文件(默认 4800,同 2.3 节)、一个 HISTORY 轮的会话。
// 然后:
// 1. 不做备份时,GET 请求(记忆列表、会话列表、文件搜索轮流)的延迟,作对照;
// 2. 删除一个空的受邀账户:服务器先在进程里做一次在线备份(backupDatabase,和升级前备份同一个函数)再删,
//    同时每 GAP_MS 发一个 GET,至少 PROBES 个、一直发到删除完成,看备份会不会卡住请求;记录删除请求的耗时和备份文件大小;
// 3. 把数据目录复制到新目录、用这份备份替换 db.sqlite,启动到 /healthz 正常的耗时,并核对记忆和会话还在。
// 只报告,不拦截(ADR 0041)。
//
// 先 `pnpm build`,再运行:
//   node scripts/perf/backup.mjs
//   MEMORIES=1000 FILES=500 HISTORY=20 node scripts/perf/backup.mjs   # 本机快速跑
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { startFakeOpenAI } from './fake-openai.mjs';
import { assertSupportedPlatform, createClient, fileMiB, NODE_FLAGS, setupOwner, sleep, startServer } from './lib.mjs';
import { summarize, writeReport } from './report.mjs';

assertSupportedPlatform('backup');
const MEMORIES = Number(process.env.MEMORIES ?? 10_000);
const FILES = Number(process.env.FILES ?? 4800);
const HISTORY = Number(process.env.HISTORY ?? 200);
const PROBES = Number(process.env.PROBES ?? 20);
const GAP_MS = Number(process.env.GAP_MS ?? 10);
const PASSWORD = 'perf-test-password-1';

const tree = mkdtempSync(join(tmpdir(), 'fatcat-perf-backup-files-'));
const roots = [0, 1].map((r) => join(tree, `root-${r}`));
for (const [r, root] of roots.entries()) {
    for (let i = 0; i < FILES; i++) {
        const dir = join(root, `d${i % 50}`, `e${i % 7}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `note-${r}-${i}.md`), `# 笔记 ${r}-${i}\n\n压测用的小文件。\n`);
    }
}

const model = await startFakeOpenAI({ replyChars: 200 });
const server = await startServer({ PERF_MODEL_KEY: 'perf-placeholder' });
let restored = null;
let failed = false;
try {
    console.log(`node flags: ${NODE_FLAGS.join(' ')}`);
    const owner = await setupOwner(server.origin, model.url);

    const seedStart = performance.now();
    for (let i = 0; i < MEMORIES; i++) {
        await owner.api('POST', '/memory', {
            text: `压测记忆 ${i}:第 ${i % 97} 号项目每周 ${(i % 7) + 1} 开例会,负责人编号 ${i}`,
            memType: 'semantic',
        });
    }
    for (const [r, path] of roots.entries()) await owner.api('POST', '/fs/roots', { path, label: `perf-${r}` });
    await owner.api('POST', '/items/sync');
    const session = (await owner.api('POST', '/sessions', {})).id;
    for (let i = 0; i < HISTORY; i++) {
        const r = await owner.send(session, `历史第 ${i + 1} 轮`);
        if (r.end !== 'run-finished') throw new Error(`history turn ${i + 1}: ${r.end}`);
    }
    // 等授权时那次后台同步也做完,免得和下面的测量重叠
    await sleep(3000);
    const dbMiB = fileMiB(join(server.dataDir, 'db.sqlite'));
    console.log(
        `seeded ${MEMORIES} memories, ${2 * FILES} files, ${HISTORY} turns in ${Math.round((performance.now() - seedStart) / 1000)} s; db ${dbMiB} MiB`,
    );

    const probePaths = ['/memory?limit=50', '/sessions', `/items/search?q=${encodeURIComponent('note-1-7')}`];
    const probe = async (i) => {
        const started = performance.now();
        await owner.api('GET', probePaths[i % probePaths.length]);
        return performance.now() - started;
    };
    /** 每 GAP_MS 发一个 GET(不等上一个回来),至少 PROBES 个,给了 until 就一直发到它完成;返回各自的耗时。 */
    const probeBurst = async (until) => {
        let done = until === undefined;
        void until?.finally(() => (done = true)).catch(() => undefined);
        const pending = [];
        for (let i = 0; i < PROBES || !done; i++) {
            pending.push(probe(i));
            await sleep(GAP_MS);
        }
        return Promise.all(pending);
    };

    const idle = summarize(await probeBurst());
    console.log(`GET without backup: ${JSON.stringify(idle)}`);

    const { code } = await owner.api('POST', '/admin/users/invites', {});
    const member = createClient(server.origin);
    await member.api('POST', '/auth/invite/accept', { code, username: 'member1', password: PASSWORD });
    const target = (await owner.api('GET', '/admin/users')).accounts.find((a) => a.username === 'member1');
    if (!target) throw new Error('the invited account is not listed');

    const deleteStart = performance.now();
    const deleting = owner.api('DELETE', `/admin/users/${target.id}`, { confirmUsername: 'member1' });
    const during = summarize(await probeBurst(deleting));
    await deleting;
    const deleteMs = performance.now() - deleteStart;
    console.log(`delete with online backup: ${Math.round(deleteMs)} ms; GET meanwhile: ${JSON.stringify(during)}`);

    const backupsDir = join(server.dataDir, 'backups');
    const backupFile = readdirSync(backupsDir).find((f) => f.endsWith('-pre-delete-account.sqlite'));
    if (!backupFile) throw new Error('no delete-account backup was written');
    const backupMiB = fileMiB(join(backupsDir, backupFile));

    const memoriesBefore = (await owner.api('GET', '/memory?limit=50')).items.map((m) => m.id);
    const sessionsBefore = (await owner.api('GET', '/sessions')).items.length;

    // 恢复:复制整个数据目录(密钥、附件等),再用备份替换数据库(升级回退说明里的做法)
    restored = await startServer({ PERF_MODEL_KEY: 'perf-placeholder' }, [], {
        waitMs: 120_000,
        prepare: (dataDir) => {
            cpSync(server.dataDir, dataDir, { recursive: true });
            for (const f of ['db.sqlite', 'db.sqlite-wal', 'db.sqlite-shm']) rmSync(join(dataDir, f), { force: true });
            cpSync(join(backupsDir, backupFile), join(dataDir, 'db.sqlite'));
        },
    });
    if (restored.startMs === null) throw new Error('the restored server did not become healthy');
    const again = createClient(restored.origin);
    await again.api('POST', '/auth/login', { username: 'owner', password: PASSWORD });
    const memoriesAfter = (await again.api('GET', '/memory?limit=50')).items.map((m) => m.id);
    const sessionsAfter = (await again.api('GET', '/sessions')).items.length;
    if (memoriesAfter.join() !== memoriesBefore.join() || sessionsAfter !== sessionsBefore) {
        throw new Error('the restored data does not match');
    }
    console.log(`restore to /healthz: ${Math.round(restored.startMs)} ms; memories and sessions match`);

    const ms = (value) => ({ value: Math.round(value * 10) / 10, unit: 'ms' });
    writeReport('backup', {
        dbMiB: { value: dbMiB, unit: 'MiB' },
        backupMiB: { value: backupMiB, unit: 'MiB' },
        deleteWithBackupMs: ms(deleteMs),
        getIdleP95: ms(idle.p95),
        getDuringBackupP95: ms(during.p95),
        getDuringBackupMax: ms(during.max),
        restoreStartMs: ms(restored.startMs),
    });
} catch (err) {
    failed = true;
    console.error(err);
} finally {
    await restored?.stop();
    await server.stop();
    await model.close();
    rmSync(tree, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
