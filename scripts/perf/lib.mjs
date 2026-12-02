// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 性能基线脚本(ADR 0054)共用的部分:起构建好的服务器、读主进程内存、带 cookie 与 CSRF 的 API 客户端、
// 读发消息的 SSE 流并记下首个 text-delta 的时间。现有的 mail-sync-rss / channel-rss 不改,仍用自己的实现。
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export { sleep };
export const root = fileURLToPath(new URL('../../', import.meta.url));
export const WINDOWS = process.platform === 'win32';
const round1 = (n) => Math.round(n * 10) / 10;

export function assertSupportedPlatform(name) {
    if (process.platform !== 'linux' && !WINDOWS) {
        console.error(`${name}: only Linux and Windows are supported`);
        process.exit(2);
    }
}

/** 与容器一致的 Node 参数:取自 docker/Dockerfile 的 NODE_OPTIONS;NODE_FLAGS 环境变量可以覆盖(空格分隔)。 */
export const NODE_FLAGS = (
    process.env.NODE_FLAGS ??
    /NODE_OPTIONS="([^"]+)"/.exec(readFileSync(join(root, 'docker/Dockerfile'), 'utf8'))?.[1] ??
    ''
)
    .split(/\s+/)
    .filter(Boolean);

/** 主进程常驻内存(MiB):Linux 读 /proc/<pid>/status 的 VmRSS,Windows 读 WorkingSet64。 */
export function rssMiB(pid) {
    if (WINDOWS) {
        const out = execFileSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)}).WorkingSet64`],
            { encoding: 'utf8' },
        );
        return round1(Number(out.trim()) / 1048576);
    }
    const kb = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1];
    return round1(Number(kb) / 1024);
}

/** 3 次采样(间隔 gapMs)的中位数,和现有内存测量一致。 */
export async function sampleRss(pid, gapMs = 5000) {
    const values = [];
    for (let i = 0; i < 3; i++) {
        if (i > 0) await sleep(gapMs);
        values.push(rssMiB(pid));
    }
    return values.sort((a, b) => a - b)[1];
}

export function fileMiB(path) {
    try {
        return round1(statSync(path).size / 1048576);
    } catch {
        return 0;
    }
}

function freePort() {
    return new Promise((resolve) => {
        const s = createServer();
        s.listen(0, '127.0.0.1', () => {
            const { port } = s.address();
            s.close(() => resolve(port));
        });
    });
}

/**
 * 在临时数据目录里起 apps/server/dist(先 `pnpm build`),等 /healthz 正常。
 * preloads 是用 --import 预加载的脚本(例如把渠道请求改到本地假服务)。
 * options.prepare(dataDir) 在启动前调用,可以先放好数据目录(例如从备份恢复);options.waitMs 是等 /healthz 的上限。
 * 返回 origin、pid、dataDir、startMs(启动到 /healthz 正常的毫秒数)与 stop()(结束进程、删临时目录;只执行一次)。
 */
export async function startServer(env = {}, preloads = [], options = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'fatcat-perf-'));
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const dataDir = join(dir, 'data');
    if (options.prepare) await options.prepare(dataDir);
    const imports = preloads.flatMap((p) => ['--import', fileURLToPath(new URL(p, import.meta.url))]);
    const spawnedAt = performance.now();
    const child = spawn(process.execPath, [...NODE_FLAGS, ...imports, 'dist/index.js'], {
        cwd: join(root, 'apps/server'),
        env: {
            ...process.env,
            NODE_ENV: 'production',
            FATCAT_AI_HOST: '127.0.0.1',
            FATCAT_AI_PORT: String(port),
            FATCAT_AI_DATA_DIR: dataDir,
            FATCAT_AI_LOG_LEVEL: 'warn',
            ...env,
        },
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    let stopped = false;
    const stop = async () => {
        if (stopped) return;
        stopped = true;
        child.kill();
        await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
        rmSync(dir, { recursive: true, force: true });
    };
    for (const [signal, code] of [
        ['SIGINT', 130],
        ['SIGTERM', 143],
    ]) {
        process.once(signal, () => void stop().finally(() => process.exit(code)));
    }
    let startMs = null;
    const deadline = spawnedAt + (options.waitMs ?? 30_000);
    while (startMs === null && performance.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`the server exited with code ${child.exitCode}`);
        try {
            if ((await fetch(`${origin}/healthz`)).ok) startMs = performance.now() - spawnedAt;
        } catch {
            /* 还没起来 */
        }
        if (startMs === null) await sleep(50);
    }
    return { origin, pid: child.pid, dataDir, startMs, stop };
}

/** 带 cookie 与 CSRF 的 API 客户端;一个客户端就是一个登录的账户。 */
export function createClient(origin) {
    const base = `${origin}/api/v1`;
    let cookie = '';
    let csrf = '';
    const headers = () => ({ cookie, 'X-CSRF-Token': csrf, 'content-type': 'application/json' });
    const remember = (res) => {
        const set = res.headers.getSetCookie();
        if (set.length === 0) return;
        const pairs = set.map((c) => c.split(';')[0]);
        cookie = pairs.join('; ');
        csrf = pairs.find((p) => p.startsWith('aip_csrf='))?.slice('aip_csrf='.length) ?? csrf;
    };
    async function api(method, path, body) {
        const res = await fetch(base + path, {
            method,
            headers: headers(),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        remember(res);
        const text = await res.text();
        if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
        return text ? JSON.parse(text) : null;
    }

    /**
     * 发一条消息,读 SSE 直到 run-finished / run-failed。返回从发出请求起到第一个 text-delta 的毫秒数(firstTokenMs)、
     * 整轮毫秒数(totalMs)、结束事件类型、这一轮用到的记忆条数(memoriesUsed)、到 run-started 的毫秒数(runStartedMs),
     * 以及开始前有没有排队(queued:run-started 之前收到了 assistant-state,ADR 0053 第 8 节)。没有 text-delta 时 firstTokenMs 为 null。
     */
    async function send(sessionId, text) {
        const started = performance.now();
        const res = await fetch(`${base}/sessions/${sessionId}/messages`, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ text }),
        });
        if (!res.ok || !res.body) throw new Error(`send → ${res.status}: ${(await res.text()).slice(0, 300)}`);
        let firstTokenMs = null;
        let end = null;
        let memoriesUsed = 0;
        let runStartedMs = null;
        let queued = false;
        let buffer = '';
        const decoder = new TextDecoder();
        for await (const chunk of res.body) {
            buffer += decoder.decode(chunk, { stream: true });
            let at;
            while ((at = buffer.indexOf('\n\n')) >= 0) {
                const frame = buffer.slice(0, at);
                buffer = buffer.slice(at + 2);
                const data = frame
                    .split('\n')
                    .filter((l) => l.startsWith('data:'))
                    .map((l) => l.slice(5).trimStart())
                    .join('\n');
                if (!data) continue;
                let event;
                try {
                    event = JSON.parse(data);
                } catch {
                    continue;
                }
                const type = event.type ?? event.event?.type;
                if (type === 'text-delta' && firstTokenMs === null) firstTokenMs = performance.now() - started;
                if (type === 'run-started' && runStartedMs === null) runStartedMs = performance.now() - started;
                if (type === 'assistant-state' && runStartedMs === null) queued = true;
                if (type === 'memory-used') memoriesUsed += (event.event?.ids ?? event.ids ?? []).length;
                if (type === 'run-finished' || type === 'run-failed') end = type;
            }
        }
        return { firstTokenMs, totalMs: performance.now() - started, end, memoriesUsed, runStartedMs, queued };
    }

    return { api, send };
}

/** 管理员登录并把模型配置档指向假的 OpenAI 兼容端点(密钥用 env: 引用,值是占位)。 */
export async function setupOwner(origin, modelUrl) {
    const client = createClient(origin);
    await client.api('POST', '/auth/setup', { username: 'owner', password: 'perf-test-password-1' });
    await client.api('POST', '/models', {
        label: 'perf-model',
        kind: 'openai-compatible',
        baseURL: modelUrl,
        apiKeyRef: 'env:PERF_MODEL_KEY',
        model: 'perf-model',
        purpose: ['chat'],
    });
    return client;
}
